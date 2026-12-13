import QRCode from "qrcode";

/**
 * The pass QR with the school mark in the middle.
 *
 * Same recipe as the admin console: level H (about 30% of the code can be
 * lost), and the mark on a white plate at a fifth of the width. A missing
 * mark falls back to the plain code, which always reads.
 */

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function brandedQrDataUrl(payload: string): Promise<string> {
  const plain = () =>
    QRCode.toDataURL(payload, { width: 512, margin: 2, errorCorrectionLevel: "H" });

  const [url, logo] = await Promise.all([plain(), loadImage("/qr-mark.png")]);
  if (!logo) return url;

  const qrImage = await loadImage(url);
  if (!qrImage) return url;

  const canvas = document.createElement("canvas");
  canvas.width = qrImage.width;
  canvas.height = qrImage.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return url;
  ctx.drawImage(qrImage, 0, 0);

  const plate = Math.round(canvas.width * 0.2);
  const pad = Math.round(plate * 0.14);
  const x = Math.round((canvas.width - plate) / 2);
  const y = Math.round((canvas.height - plate) / 2);
  const radius = Math.round(plate * 0.2);

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, plate, plate, radius);
  } else {
    ctx.rect(x, y, plate, plate);
  }
  ctx.fill();

  // Keep the shape of the mark: fit it inside the plate, never squeeze it.
  const box = plate - pad * 2;
  const ratio = logo.naturalWidth / (logo.naturalHeight || 1) || 1;
  const drawW = ratio >= 1 ? box : Math.round(box * ratio);
  const drawH = ratio >= 1 ? Math.round(box / ratio) : box;
  ctx.drawImage(
    logo,
    x + Math.round((plate - drawW) / 2),
    y + Math.round((plate - drawH) / 2),
    drawW,
    drawH,
  );

  return canvas.toDataURL("image/png");
}
