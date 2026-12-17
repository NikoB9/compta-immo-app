import "server-only";

/** Headers only accept Latin-1, so the name is percent-encoded (RFC 8187). */
export function contentDisposition(type: "inline" | "attachment", filename: string) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename*=UTF-8''${encoded}`;
}
