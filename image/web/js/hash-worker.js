// Hashes a file for up2k: base64url of the first 33 bytes of the SHA-512 of each chunk.
onmessage = async ({ data: { file, chunk } }) => {
  try {
    const hashes = [];
    for (let at = 0; at < file.size; at += chunk) {
      const buf = await file.slice(at, at + chunk).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', buf), 0, 33);
      hashes.push(btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_'));
      postMessage({ progress: Math.min(1, (at + chunk) / file.size) });
    }
    postMessage({ hashes });
  } catch (e) {
    postMessage({ error: String(e) });
  }
};
