import type { AudioAnalysis } from '../types/audio';

const CHUNK_THRESHOLD_BYTES = 16 * 1024 * 1024; // 16 MB
const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB chunks stay safely below proxy limits

export async function fetchJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<T> {
  const maxAttempts = 4;
  let res: Response | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    res = await fetch(input, init);
    if ((res.status === 429 || res.status === 503) && attempt < maxAttempts - 1) {
      const retryHdr = res.headers.get('retry-after');
      const hdrSec = retryHdr ? Number.parseFloat(retryHdr) : NaN;
      const waitMs =
        Number.isFinite(hdrSec) && hdrSec > 0
          ? Math.min(10000, Math.round(hdrSec * 1000))
          : 1200 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    break;
  }
  if (!res) {
    throw new Error('Network request failed. Please retry.');
  }

  if (res.status === 429) {
    throw new Error('Server is temporarily busy (rate limit exceeded). Please wait a few seconds and try again.');
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (
    contentType.startsWith('audio/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('image/') ||
    contentType.includes('application/octet-stream')
  ) {
    throw new Error(`Expected a JSON response from the server, but received binary media (${res.status}).`);
  }

  const text = await res.text();
  const trimmed = text.trim();

  if (trimmed.startsWith('<!') || trimmed.startsWith('<html')) {
    if (res.status === 413) {
      throw new Error('File exceeds single-request proxy limit. Retrying via chunked upload is recommended.');
    }
    if (res.status >= 500) {
      throw new Error(`Server returned an unexpected HTML error (${res.status}). Please retry in a moment.`);
    }
    throw new Error(
      `API endpoint returned HTML instead of JSON (${res.status}). If the server just restarted, refresh the page and try again.`
    );
  }

  let data: unknown;
  try {
    data = trimmed ? JSON.parse(trimmed) : {};
  } catch {
    const looksBinary = trimmed.includes('\uFFFD') || trimmed.includes('\u0000');
    throw new Error(
      looksBinary
        ? `Server returned unreadable binary data instead of JSON (${res.status}).`
        : `Invalid JSON response from server (${res.status}): ${trimmed.slice(0, 120)}`
    );
  }

  if (!res.ok) {
    const errObj = data as { error?: string; message?: string };
    throw new Error(errObj.error || errObj.message || `Request failed (${res.status})`);
  }

  return data as T;
}

export async function uploadAudioFileWithChunking(
  file: File,
  onProgress?: (pct: number) => void
): Promise<AudioAnalysis> {
  if (file.size <= CHUNK_THRESHOLD_BYTES) {
    const form = new FormData();
    form.append('audio', file);
    onProgress?.(25);
    const data = await fetchJson<{ analysis: AudioAnalysis }>('/api/upload', {
      method: 'POST',
      body: form,
    });
    onProgress?.(100);
    return data.analysis;
  }

  // Chunked upload for large audio files (> 16 MB)
  const initData = await fetchJson<{ uploadId: string }>('/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: file.name, fileSize: file.size }),
  });

  const totalChunks = Math.ceil(file.size / CHUNK_SIZE_BYTES);
  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);

    await fetchJson<{ ok: boolean }>(
      `/api/upload/chunk?uploadId=${encodeURIComponent(initData.uploadId)}&index=${idx}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: slice,
      }
    );

    const pct = Math.min(90, Math.round(((idx + 1) / totalChunks) * 85));
    onProgress?.(pct);
  }

  const doneData = await fetchJson<{ analysis: AudioAnalysis }>('/api/upload/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId: initData.uploadId, fileName: file.name, fileSize: file.size }),
  });
  onProgress?.(100);
  return doneData.analysis;
}

export async function downloadAudioExport(url: string, fileName: string): Promise<void> {
  let blob: Blob;
  const res = await fetch(url);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (res.ok && !contentType.includes('text/html') && !contentType.includes('application/json')) {
    blob = await res.blob();
  } else if (res.status >= 500 || res.status === 413) {
    // Fallback to 12 MB Range chunks for large lossless WAV exports
    const chunks: BlobPart[] = [];
    let offset = 0;
    let totalSize = Infinity;
    const chunkLen = 12 * 1024 * 1024;
    let detectedType = 'application/octet-stream';

    while (offset < totalSize) {
      const partRes = await fetch(url, {
        headers: { Range: `bytes=${offset}-${offset + chunkLen - 1}` },
      });
      if (!partRes.ok && partRes.status !== 206) {
        throw new Error(`Download failed (${partRes.status}). Please re-render and try again.`);
      }
      const partType = (partRes.headers.get('content-type') || '').toLowerCase();
      if (partType.includes('text/html') || partType.includes('application/json')) {
        throw new Error('Export file unavailable on server. Please re-render the audio.');
      }
      if (partType) detectedType = partType;

      const rangeHdr = partRes.headers.get('Content-Range');
      if (rangeHdr) {
        const m = rangeHdr.match(/\/(\d+)$/);
        if (m) totalSize = Number.parseInt(m[1], 10);
      } else {
        totalSize = 0;
      }

      const buf = await partRes.arrayBuffer();
      if (buf.byteLength === 0) break;
      chunks.push(buf);
      offset += buf.byteLength;
      if (partRes.status === 200) break;
    }
    blob = new Blob(chunks, { type: detectedType });
  } else {
    const errText = await res.text();
    let msg = `Download failed (${res.status}).`;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // ignore non-json
    }
    throw new Error(msg);
  }

  const objUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}
