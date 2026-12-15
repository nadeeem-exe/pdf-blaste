import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_UPLOAD_REQUEST_BYTES,
  parseContentLength,
  parsePageCount,
  sanitizeFileName,
  sanitizeTitle
} from "../src/validation.js";

test("sanitizes Windows paths and header-sensitive filename characters", () => {
  assert.equal(sanitizeFileName("..\\private\\report\r\n.pdf"), "report.pdf");
  assert.equal(sanitizeFileName(""), "scan-file");
});

test("validates page count against uploaded source image count", () => {
  assert.equal(parsePageCount("3", 3), 3);
  assert.equal(parsePageCount("3", 2), null);
  assert.equal(parsePageCount("21", 21), null);
  assert.equal(parsePageCount("1.5", 1), null);
});

test("normalizes scan titles and enforces the database length", () => {
  assert.equal(sanitizeTitle("  tax\u0000  papers  "), "tax papers");
  assert.equal(sanitizeTitle("x".repeat(150)).length, 120);
});

test("parses upload lengths and rejects missing, malformed, or unsafe values", () => {
  assert.equal(parseContentLength("1024"), 1024);
  assert.equal(parseContentLength(String(MAX_UPLOAD_REQUEST_BYTES)), MAX_UPLOAD_REQUEST_BYTES);
  assert.equal(parseContentLength(undefined), null);
  assert.equal(parseContentLength("1e3"), null);
  assert.equal(parseContentLength("9007199254740992"), null);
});
