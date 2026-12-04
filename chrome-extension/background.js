function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  return '"' + text.replace(/"/g, '""') + '"';
}

function buildCsv(rows) {
  const columns = ["username", "comment_text", "timestamp", "like_count", "is_reply"];
  const lines = [columns.map(csvCell).join(",")];

  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(
      column === "is_reply" ? (row[column] ? "true" : "false") : row[column]
    )).join(","));
  }

  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function toBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    for (let index = 0; index < chunk.length; index += 1) {
      binary += String.fromCharCode(chunk[index]);
    }
  }
  return btoa(binary);
}

function safePostId(value) {
  return String(value || "post").replace(/[^A-Za-z0-9_-]/g, "");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "DOWNLOAD_INSTAGRAM_CSV") return false;

  (async () => {
    if (!Array.isArray(message.rows)) throw new Error("No comment data was provided.");
    const date = new Date().toISOString().slice(0, 10);
    const filename = `instagram_comments_${safePostId(message.postId)}_${date}.csv`;
    const csv = buildCsv(message.rows);
    const url = `data:text/csv;charset=utf-8;base64,${toBase64Utf8(csv)}`;

    const downloadId = await chrome.downloads.download({
      url,
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    });

    return { ok: true, downloadId, filename, count: message.rows.length };
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});