# PDF BLASTE

[🔴 Live Demo on Vercel](https://pdf-blaste.vercel.app/) · [GitHub Pages backup](https://nadeeem-exe.github.io/pdf-blaste/)

PDF BLASTE is a client-side photo-to-PDF scanner. Scanning and PDF creation stay local. Optional cloud saves require sign-in and an explicit save action.

## Cloud architecture

- Firebase Authentication handles email/password, Google, and GitHub sign-in.
- The Express API verifies Firebase ID tokens and scopes every database query to the verified Firebase user ID.
- PostgreSQL stores scan titles, page counts, and file metadata.
- A private Google Cloud Storage bucket stores uploaded photos and generated PDFs. Files are streamed back through the authenticated API; the bucket is never public.
- Cloud saves support up to 20 photos plus one PDF, with a 25 MiB per-file, 30 MiB per-request, and 1 GiB per-account storage limit. The API requires a valid `Content-Length` header to bound its in-memory multipart uploads. Accounts are limited to 10 cloud saves per hour.

## Configure Firebase

1. Create a Firebase project and register a **Web app**.
2. In **Authentication → Sign-in method**, enable Email/Password, Google, and GitHub.
3. For GitHub, create an OAuth app in GitHub Developer Settings. Copy the OAuth redirect URI shown in Firebase's GitHub provider configuration into the GitHub app's callback URL, then enter the GitHub client ID and secret in Firebase. Never put the GitHub client secret in this project's files.
4. Copy the Firebase web app's `apiKey`, `authDomain`, `projectId`, and `appId` into `firebase-config.js`. These web app settings are public client configuration, not server secrets.
5. Add `localhost` and your Firebase Hosting domain to **Authentication → Settings → Authorized domains**.

## Configure PostgreSQL and Cloud Storage

1. Create a PostgreSQL database and a private Google Cloud Storage bucket. Keep uniform bucket-level access enabled and do not grant public access.
2. Create a runtime service account for Cloud Run with **Cloud SQL Client** and **Storage Object Admin** access to the bucket.
3. Copy `.env.example` to `.env` for local work and set `FIREBASE_PROJECT_ID`, `DATABASE_URL`, and `GCS_BUCKET`. Keep `.env` private; it is git-ignored.
4. Install dependencies, apply the schema, and start the API:

   ```sh
   npm install
   npm run db:migrate
   npm run dev
   ```

   The API listens on port 8080. For local browser testing, serve the app in a second terminal:

   ```sh
   python -m http.server 8000
   ```

   Open `http://localhost:8000`; the frontend sends API requests to `http://localhost:8080`. `gcloud auth application-default login` provides local Google Cloud credentials for Firebase Admin and Cloud Storage. The PostgreSQL database must be reachable from your machine.

## Deploy

Deploy the API to Cloud Run in `us-central1` (or update the region in `firebase.json`). Store `DATABASE_URL` in Secret Manager, and grant the Cloud Run service account access to that secret, the Cloud SQL instance, and the private bucket. The API also needs `FIREBASE_PROJECT_ID` and `GCS_BUCKET` environment variables.

Example deployment command; replace the uppercase placeholders and create the `DATABASE_URL` Secret Manager secret first. The API buffers uploads in memory, so the 30 MiB request cap stays below Cloud Run's 32 MiB HTTP/1 request limit; the concurrency setting also limits simultaneous buffered uploads. The Cloud SQL connection name format is `PROJECT_ID:REGION:INSTANCE`; use a Unix-socket connection string such as `postgresql://USER:PASSWORD@/DATABASE?host=/cloudsql/PROJECT_ID:REGION:INSTANCE` for `DATABASE_URL`.

```sh
gcloud run deploy pdf-blaste-api --source . --region us-central1 --memory 1Gi --concurrency 10 --allow-unauthenticated --service-account RUNTIME_SERVICE_ACCOUNT --add-cloudsql-instances PROJECT_ID:REGION:INSTANCE --set-env-vars FIREBASE_PROJECT_ID=PROJECT_ID,GCS_BUCKET=BUCKET_NAME --set-secrets DATABASE_URL=DATABASE_URL:latest
```

The Cloud Run service is publicly reachable so Firebase Hosting can proxy requests to it; private scan endpoints still require a valid Firebase ID token. The health endpoint exposes no user data.

Then select the Firebase project and deploy Hosting:

```sh
npm install --global firebase-tools
firebase login
firebase use --add
firebase deploy --only hosting
```

`firebase.json` routes `/api/**` to the Cloud Run service and excludes backend source/configuration from the public Hosting bundle. Authentication does not work when opening `index.html` directly as a `file://` URL.
