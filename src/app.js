import "dotenv/config";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import pg from "pg";
import helmet from "helmet";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { Storage } from "@google-cloud/storage";
import {
  MAX_UPLOAD_REQUEST_BYTES,
  parseContentLength,
  parsePageCount,
  sanitizeFileName,
  sanitizeTitle
} from "./validation.js";

const requiredEnvironment = ["FIREBASE_PROJECT_ID", "DATABASE_URL", "GCS_BUCKET"];
for (const key of requiredEnvironment) {
  if (!process.env[key]) throw new Error(`${key} must be configured before starting the API.`);
}

const firebaseApp = initializeApp({
  credential: applicationDefault(),
  projectId: process.env.FIREBASE_PROJECT_ID
});
const firebaseAuth = getAuth(firebaseApp);
const storage = new Storage({ projectId: process.env.FIREBASE_PROJECT_ID });
const bucket = storage.bucket(process.env.GCS_BUCKET);
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ...(process.env.PGSSLMODE === "require" ? { ssl: { rejectUnauthorized: true } } : {})
});

const app = express();
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "http://localhost:8000,http://127.0.0.1:8000")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
    files: 21,
    fields: 2,
    fieldSize: 256
  },
  fileFilter(_request, file, callback) {
    const supported = file.mimetype === "application/pdf" ||
      ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/avif"].includes(file.mimetype);
    if (!supported) {
      callback(Object.assign(new Error("Only PDF, JPEG, PNG, WebP, HEIC, HEIF, and AVIF files can be saved."), { statusCode: 415 }));
      return;
    }
    callback(null, true);
  }
});
const userSaveLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  keyGenerator: (request) => request.user.uid,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Cloud save limit reached. Try again later." }
});

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.includes(origin));
  },
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"]
}));
app.use(express.json({ limit: "1mb" }));
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false }));

function requireFirebaseUser(request, response, next) {
  const authorization = request.get("authorization") ?? "";
  const token = authorization.match(/^Bearer (.+)$/i)?.[1];
  if (!token) {
    response.status(401).json({ error: "Sign in before saving or viewing cloud scans." });
    return;
  }

  firebaseAuth.verifyIdToken(token).then((decodedToken) => {
    request.user = { uid: decodedToken.uid };
    next();
  }).catch((error) => {
    console.warn("Firebase ID token verification failed:", error.code ?? error.message);
    response.status(401).json({ error: "Your sign-in expired. Sign in again and retry." });
  });
}

function requireContentLength(request, response, next) {
  const contentLength = parseContentLength(request.get("content-length"));
  if (contentLength === null) {
    response.status(411).json({ error: "A scan upload must include a valid Content-Length header." });
    return;
  }
  if (contentLength > MAX_UPLOAD_REQUEST_BYTES) {
    response.status(413).json({ error: "A scan upload cannot exceed 30 MiB." });
    return;
  }
  next();
}

function cleanUpObjects(objectKeys) {
  return Promise.allSettled(objectKeys.map((key) => bucket.file(key).delete({ ignoreNotFound: true })));
}

app.get("/api/health", async (_request, response, next) => {
  try {
    await pool.query("SELECT 1");
    response.json({ status: "ok" });
  } catch (error) {
    next(error);
  }
});

app.get("/api/scans", requireFirebaseUser, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT s.id, s.title, s.page_count, s.created_at,
              COALESCE(
                json_agg(json_build_object(
                  'id', f.id,
                  'kind', f.kind,
                  'fileName', f.original_name,
                  'sizeBytes', f.size_bytes
                ) ORDER BY f.kind, f.original_name) FILTER (WHERE f.id IS NOT NULL),
                '[]'
              ) AS files
       FROM scans s
       LEFT JOIN scan_files f ON f.scan_id = s.id AND f.owner_uid = s.owner_uid
       WHERE s.owner_uid = $1
       GROUP BY s.id
       ORDER BY s.created_at DESC
       LIMIT 100`,
      [request.user.uid]
    );
    response.json({ scans: result.rows });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/scans/:scanId", requireFirebaseUser, async (request, response, next) => {
  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;
    const scan = await client.query(
      "SELECT id FROM scans WHERE id = $1 AND owner_uid = $2 FOR UPDATE",
      [request.params.scanId, request.user.uid]
    );
    if (scan.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      response.status(404).json({ error: "That saved scan was not found." });
      return;
    }

    const objects = await client.query(
      "SELECT object_key FROM scan_files WHERE scan_id = $1 AND owner_uid = $2",
      [request.params.scanId, request.user.uid]
    );
    const deletions = await Promise.allSettled(
      objects.rows.map(({ object_key }) => bucket.file(object_key).delete({ ignoreNotFound: true }))
    );
    const deletionFailure = deletions.find((result) => result.status === "rejected");
    if (deletionFailure) {
      console.error("Could not remove every object for a saved scan:", deletionFailure.reason);
      throw Object.assign(new Error("Could not delete all cloud files. Retry the delete operation."), { statusCode: 409 });
    }

    await client.query("DELETE FROM scans WHERE id = $1 AND owner_uid = $2", [request.params.scanId, request.user.uid]);
    await client.query("COMMIT");
    transactionStarted = false;
    response.status(204).end();
  } catch (error) {
    if (transactionStarted && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back scan deletion:", rollbackError);
      }
    }
    next(error);
  } finally {
    client?.release();
  }
});

app.post(
  "/api/scans",
  requireFirebaseUser,
  userSaveLimiter,
  requireContentLength,
  upload.fields([{ name: "images", maxCount: 20 }, { name: "pdf", maxCount: 1 }]),
  async (request, response, next) => {
    const images = request.files?.images ?? [];
    const pdf = request.files?.pdf?.[0];
    const pageCount = parsePageCount(request.body.pageCount, images.length);
    const title = sanitizeTitle(request.body.title);

    if (!pdf || images.length === 0 || pageCount === null || !title) {
      response.status(400).json({ error: "A title, matching page count, at least one image, and a generated PDF are required." });
      return;
    }

    const scanId = randomUUID();
    const files = [
      ...images.map((file) => ({ file, kind: "image", id: randomUUID() })),
      { file: pdf, kind: "pdf", id: randomUUID() }
    ].map(({ file, kind, id }) => ({
      id,
      kind,
      file,
      originalName: sanitizeFileName(file.originalname),
      objectKey: `private/${request.user.uid}/${scanId}/${id}`
    }));

    const uploadedKeys = [];
    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [request.user.uid]);
      const usage = await client.query(
        "SELECT COALESCE(SUM(size_bytes), 0)::text AS bytes FROM scan_files WHERE owner_uid = $1",
        [request.user.uid]
      );
      const currentBytes = BigInt(usage.rows[0].bytes);
      const incomingBytes = BigInt(files.reduce((total, entry) => total + entry.file.size, 0));
      if (currentBytes + incomingBytes > 1024n * 1024n * 1024n) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        response.status(413).json({ error: "Your cloud vault is full. Delete some stored files before saving more." });
        return;
      }

      const uploads = await Promise.allSettled(files.map(async (entry) => {
        await bucket.file(entry.objectKey).save(entry.file.buffer, {
          resumable: false,
          validation: "crc32c",
          metadata: {
            contentType: entry.file.mimetype,
            contentDisposition: `attachment; filename="${entry.originalName}"`,
            cacheControl: "private, no-store"
          }
        });
        uploadedKeys.push(entry.objectKey);
      }));
      const uploadFailure = uploads.find((result) => result.status === "rejected");
      if (uploadFailure) throw uploadFailure.reason;

      await client.query(
        "INSERT INTO scans (id, owner_uid, title, page_count) VALUES ($1, $2, $3, $4)",
        [scanId, request.user.uid, title, pageCount]
      );
      for (const entry of files) {
        await client.query(
          `INSERT INTO scan_files
             (id, scan_id, owner_uid, kind, original_name, content_type, size_bytes, object_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [entry.id, scanId, request.user.uid, entry.kind, entry.originalName, entry.file.mimetype, entry.file.size, entry.objectKey]
        );
      }
      await client.query("COMMIT");
      transactionStarted = false;
      response.status(201).json({
        id: scanId,
        title,
        pageCount,
        fileCount: files.length
      });
    } catch (error) {
      if (transactionStarted && client) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Could not roll back scan metadata transaction:", rollbackError);
        }
      }
      const cleanupResults = await cleanUpObjects(uploadedKeys);
      cleanupResults.filter((result) => result.status === "rejected")
        .forEach((result) => console.error("Could not remove an incomplete scan object:", result.reason));
      next(error);
    } finally {
      client?.release();
    }
  }
);

app.get("/api/scans/:scanId/files/:fileId/download", requireFirebaseUser, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT f.object_key, f.original_name, f.content_type, f.size_bytes
       FROM scan_files f
       JOIN scans s ON s.id = f.scan_id AND s.owner_uid = f.owner_uid
       WHERE f.id = $1 AND f.scan_id = $2 AND f.owner_uid = $3`,
      [request.params.fileId, request.params.scanId, request.user.uid]
    );
    if (result.rowCount === 0) {
      response.status(404).json({ error: "That saved scan file was not found." });
      return;
    }

    const file = bucket.file(result.rows[0].object_key);
    const [exists] = await file.exists();
    if (!exists) {
      response.status(404).json({ error: "That cloud file is no longer available." });
      return;
    }

    response.setHeader("Content-Type", result.rows[0].content_type);
    response.setHeader("Content-Length", result.rows[0].size_bytes);
    response.setHeader("Content-Disposition", `attachment; filename="${sanitizeFileName(result.rows[0].original_name)}"`);
    response.setHeader("Cache-Control", "private, no-store");
    await pipeline(file.createReadStream(), response);
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" || error.code === "LIMIT_FILE_COUNT" ? 413 : 400;
    response.status(status).json({ error: status === 413 ? "The scan exceeds the upload limits." : "The uploaded scan fields are invalid." });
    return;
  }
  if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("Unhandled PDF BLASTE API error:", error);
  response.status(500).json({ error: "The server could not complete the request." });
});

export { app, pool };
