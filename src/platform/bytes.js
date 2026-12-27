// The size of a text in UTF-8 and the base64 of binary data (Buffer or Uint8Array).
function byteLength(text) {
  return Buffer.byteLength(text);
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

module.exports = { byteLength, toBase64 };
