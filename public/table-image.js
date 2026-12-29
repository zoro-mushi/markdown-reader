const limit = 12000000;

export function imageScale(width, height) {
  if (width > 8192 || height > 8192 || width * height > limit) {
    throw new RangeError('表格过大，请改用 TSV 或分行复制');
  }
  return Math.min(2, Math.sqrt(limit / (width * height)), 8192 / width, 8192 / height);
}

export function resolveImageWidths(measuredWidths, customWidths, fontScale = 1) {
  if (
    Array.isArray(customWidths) &&
    customWidths.length === measuredWidths.length &&
    customWidths.every(w => Number.isFinite(w) && w > 0)
  ) {
    const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
    return customWidths.map(w => Math.max(56, Math.min(1200, Math.round(w * scale))));
  }
  return measuredWidths;
}

// Render clean cell text rather than taking a screenshot of the visible scroll area.
export function tableImage(rows, align, customWidths, fontScale = 1) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '16px "Microsoft YaHei UI", sans-serif';
  ctx.font = 'bold ' + font;
  const measuredWidths = align.map((_, j) => {
    let width = 90;
    for (const row of rows) width = Math.max(width, Math.min(360, Math.ceil(ctx.measureText(row[j]).width) + 30));
    return width;
  });
  const widths = resolveImageWidths(measuredWidths, customWidths, fontScale);
  const width = widths.reduce((sum, value) => sum + value, 1);
  imageScale(width, rows.length * 40);
  let height = 1;
  const layout = rows.map(row => {
    let lines = 1;
    const cells = row.map((text, j) => {
      let line = '';
      const parts = [];
      for (const char of text) {
        if (line && ctx.measureText(line + char).width > widths[j] - 24) {
          parts.push(line);
          imageScale(width, height + parts.length * 24);
          line = '';
        }
        line += char;
      }
      parts.push(line);
      lines = Math.max(lines, parts.length);
      return parts;
    });
    const size = lines * 24 + 16;
    height += size;
    imageScale(width, height);
    return { cells, size };
  });
  const scale = imageScale(width, height);
  canvas.width = Math.floor(width * scale);
  canvas.height = Math.floor(height * scale);
  ctx.scale(scale, scale);
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#c4ccda';
  let y = 0.5;
  layout.forEach(({ cells, size }, i) => {
    ctx.font = (i ? '' : 'bold ') + font;
    let x = 0.5;
    cells.forEach((lines, j) => {
      const w = widths[j];
      ctx.fillStyle = i ? '#ffffff' : '#eef2fa';
      ctx.fillRect(x, y, w, size);
      ctx.strokeRect(x, y, w, size);
      ctx.fillStyle = '#232b3c';
      ctx.textAlign = align[j] || 'left';
      const left = x + (align[j] === 'right' ? w - 12 : align[j] === 'center' ? w / 2 : 12);
      lines.forEach((line, n) => ctx.fillText(line, left, y + 20 + n * 24));
      x += w;
    });
    y += size;
  });
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片生成失败'))));
}
