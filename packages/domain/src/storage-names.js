const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|desktop\.ini|forms)$/i;

/**
 * Make one readable file or folder name that OneDrive accepts.
 *
 * @param {string} text
 * @param {string} fallback used when nothing readable is left
 * @param {number} [maxLength]
 * @returns {string}
 */
export function storageName(text, fallback, maxLength = 80) {
  const clean = text.normalize("NFC")
    .replaceAll('"', "'")
    .replace(/[\u0000-\u001f\u007f*:<>?/\\|#%]+/gu, "-")
    .replace(/_vti_/giu, "vti")
    .replace(/\s+/gu, " ");
  const name = trimEdges([...trimEdges(clean)].slice(0, maxLength).join(""));
  if (!name) return fallback;
  return RESERVED.test(name) ? `${name}_` : name;
}

/**
 * Choose a path that no other copied file uses. OneDrive ignores case.
 *
 * @param {Set<string>} taken keys from `pathKey`, extended with the chosen path
 * @param {string} folder
 * @param {string} name without extension
 * @param {string} extension with its dot, or empty
 * @param {string} id tells apart two files with the same name
 * @returns {string}
 */
export function freePath(taken, folder, name, extension, id) {
  const plain = `${folder}/${name}${extension}`;
  const path = taken.has(pathKey(plain)) ? distinctPath(plain, id) : plain;
  taken.add(pathKey(path));
  return path;
}

/** @param {string} path @param {string} id @returns {string} */
export function distinctPath(path, id) {
  const extension = /\.[a-z0-9]+$/i.exec(path)?.[0] ?? "";
  return `${path.slice(0, path.length - extension.length)} (${id})${extension}`;
}

/** @param {string} path @returns {string} */
export function pathKey(path) {
  return path.normalize("NFC").toLowerCase();
}

/** @param {string} value @returns {string} */
function trimEdges(value) {
  return value.replace(/^[\s.~$-]+|[\s.-]+$/gu, "");
}
