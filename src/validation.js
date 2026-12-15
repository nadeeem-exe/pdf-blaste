export const MAX_UPLOAD_REQUEST_BYTES = 30 * 1024 * 1024;

export function sanitizeFileName(value) {
  const fileName = String(value ?? "").replaceAll("\\", "/").split("/").pop() ?? "";
  const sanitized = fileName
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .trim()
    .slice(0, 120);
  return sanitized || "scan-file";
}

export function sanitizeTitle(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function parseContentLength(value) {
  const contentLength = String(value ?? "");
  if (!/^\d+$/.test(contentLength)) return null;
  const parsedLength = Number(contentLength);
  return Number.isSafeInteger(parsedLength) ? parsedLength : null;
}

export function parsePageCount(value, imageCount) {
  if (!/^\d+$/.test(String(value ?? ""))) return null;
  const pageCount = Number(value);
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 20 || pageCount !== imageCount) return null;
  return pageCount;
}
