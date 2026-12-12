export async function readRequestBody(request, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('音檔超過大小限制'), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) throw Object.assign(new Error('缺少 multipart boundary'), { statusCode: 400 });
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  const parts = [];
  let cursor = body.indexOf(boundary) + boundary.length;
  while (cursor >= boundary.length) {
    if (body.subarray(cursor, cursor + 2).toString() === '--') break;
    if (body.subarray(cursor, cursor + 2).toString() === '\r\n') cursor += 2;
    const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), cursor);
    if (headerEnd < 0) break;
    const headers = body.subarray(cursor, headerEnd).toString('utf8');
    const next = body.indexOf(boundary, headerEnd + 4);
    if (next < 0) break;
    const data = body.subarray(headerEnd + 4, next - 2);
    const dispositionLine = /content-disposition:\s*([^\r\n]+)/i.exec(headers)?.[1] || '';
    const fieldName = /(?:^|;)\s*name="([^"]+)"/i.exec(dispositionLine)?.[1];
    const filename = /(?:^|;)\s*filename="([^"]*)"/i.exec(dispositionLine)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim();
    if (fieldName) parts.push({ name: fieldName, filename, contentType: type, data });
    cursor = next + boundary.length;
  }
  return parts;
}
