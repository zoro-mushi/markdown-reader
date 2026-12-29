import { copyFeedback, resetCopyFeedback } from './copy-feedback.js';

export const ASSET_IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

export function isAssetImagePath(assetPath) {
  return typeof assetPath === 'string' && ASSET_IMAGE_RE.test(assetPath);
}

export function assetTitle(url, opener) {
  const imgAlt = opener?.querySelector?.('img')?.alt?.trim();
  if (imgAlt) return imgAlt;
  const rawPath = url?.searchParams?.get?.('path') || '';
  const fileName = rawPath.split(/[/\\]/).pop()?.trim();
  if (fileName) return fileName;
  const linkText = opener?.textContent?.trim();
  if (linkText) return linkText;
  return '图片';
}

async function fetchAssetError(href, fallback) {
  try {
    const response = await fetch(href);
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (typeof body?.error === 'string' && body.error) return body.error;
    }
  } catch { /* Fall back to generic message when error details are unavailable. */ }
  return fallback;
}

export function initImageViewer(article, toast) {
  const viewer = document.querySelector('#image-viewer');
  const $ = selector => viewer.querySelector(selector);
  const stage = $('#image-stage'), image = $('img'), copy = $('#image-copy');
  let source, focusReturn, scale, x, y, drag, fit, loadSequence = 0;
  function paint() {
    if (!source) return;
    const limitX = Math.max(0, (source.naturalWidth * scale - stage.clientWidth) / 2);
    const limitY = Math.max(0, (source.naturalHeight * scale - stage.clientHeight) / 2);
    x = Math.min(limitX, Math.max(-limitX, x));
    y = Math.min(limitY, Math.max(-limitY, y));
    image.style.width = source.naturalWidth * scale + 'px';
    image.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    $('output').textContent = Math.round(scale * 100) + '%';
    stage.style.cursor = limitX || limitY ? 'grab' : 'default';
  }
  function adapt() {
    if (!source) return;
    fit = true;
    x = y = 0;
    scale = Math.min(1, stage.clientWidth / source.naturalWidth, stage.clientHeight / source.naturalHeight);
    paint();
  }
  function zoom(next, px = 0, py = 0) {
    if (!source) return;
    fit = false;
    next = Math.min(12, Math.max(Math.min(scale, 0.1), next));
    x = px + (x - px) * next / scale;
    y = py + (y - py) * next / scale;
    scale = next;
    paint();
  }
  $('#zoom-out').onclick = () => zoom(scale / 1.25);
  $('#zoom-in').onclick = () => zoom(scale * 1.25);
  $('#zoom-fit').onclick = adapt;
  $('#zoom-actual').onclick = () => zoom(1);
  viewer.onkeydown = event => {
    if (event.ctrlKey || event.metaKey || !source) return;
    const action = ({ '-': 'out', '=': 'in', '+': 'in', '0': 'fit', '1': 'actual' })[event.key];
    if (action) { event.preventDefault(); $('#zoom-' + action).click(); }
  };
  stage.onwheel = event => {
    event.preventDefault();
    if (!source) return;
    const rect = stage.getBoundingClientRect();
    zoom(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX - rect.left - rect.width / 2,
      event.clientY - rect.top - rect.height / 2);
  };
  stage.onpointerdown = event => {
    if (!source || event.button || drag) return;
    const rect = image.getBoundingClientRect();
    const onImage = rect.width > 0 && rect.height > 0 &&
      event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
    stage.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId,
      x: event.clientX - x,
      y: event.clientY - y,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      onImage
    };
  };
  stage.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
      drag.moved = true;
    }
    x = event.clientX - drag.x;
    y = event.clientY - drag.y;
    paint();
  };
  stage.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    const shouldClose = !drag.onImage && !drag.moved;
    drag = null;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    if (shouldClose && viewer.open) viewer.close();
  };
  stage.onpointercancel = () => { drag = null; };
  stage.onlostpointercapture = () => { drag = null; };
  new ResizeObserver(() => { if (viewer.open && source) fit ? adapt() : paint(); }).observe(stage);

  function png() {
    return new Promise((resolve, reject) => {
      if (!source) return reject(new Error('未打开图片'));
      if (source.naturalWidth * source.naturalHeight > 32000000) return reject(new Error('图片过大'));
      const canvas = document.createElement('canvas');
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      canvas.getContext('2d').drawImage(source, 0, 0);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('转换失败')), 'image/png');
    });
  }
  copy.onclick = () => {
    if (!source) return;
    copyFeedback(copy, '图片', () =>
      navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]), toast,
      '无法复制，请检查图片尺寸、跨域限制或剪贴板权限');
  };
  $('#image-save').onclick = () => {
    if (!source) return;
    const url = new URL(source.currentSrc || source.src, location.href);
    if (url.origin !== location.origin && url.protocol !== 'data:') return toast('外部图片请右键另存为');
    const link = document.createElement('a');
    link.href = url.href;
    link.download = url.searchParams.get('path')?.split(/[/\\]/).pop() || 'image';
    link.click();
  };
  viewer.onclose = () => {
    loadSequence++;
    resetCopyFeedback(copy);
    image.removeAttribute('src');
    if (focusReturn?.isConnected) focusReturn.focus({ preventScroll: true });
    drag = source = focusReturn = null;
  };
  function show(target, opener = target, title = target?.alt) {
    if (!target?.naturalWidth || !target?.naturalHeight) return toast('图片尚未加载成功');
    loadSequence++;
    source = target;
    focusReturn = opener;
    image.src = target.currentSrc || target.src;
    image.alt = title || '';
    $('strong').textContent = (title || '图片') + '　' + target.naturalWidth + ' × ' + target.naturalHeight;
    if (!viewer.open) viewer.showModal();
    adapt();
  }
  async function openAsset(url, opener) {
    const assetPath = url.searchParams.get('path') || '';
    const title = assetTitle(url, opener);
    if (!isAssetImagePath(assetPath)) {
      toast(await fetchAssetError(url.href, '首版仅允许读取本地图片和 Markdown 文档'));
      return;
    }
    const nestedImg = opener?.querySelector?.('img');
    if (nestedImg?.naturalWidth && nestedImg?.naturalHeight &&
        new URL(nestedImg.currentSrc || nestedImg.src, location.href).href === url.href) {
      show(nestedImg, opener, title);
      return;
    }
    const seq = ++loadSequence;
    const loader = new Image();
    loader.referrerPolicy = 'no-referrer';
    const loaded = await new Promise(resolve => {
      loader.onload = () => resolve(true);
      loader.onerror = () => resolve(false);
      loader.src = url.href;
    });
    if (seq !== loadSequence || (opener && !opener.isConnected)) return;
    if (!loaded || !loader.naturalWidth || !loader.naturalHeight) {
      const message = await fetchAssetError(url.href, '图片加载失败');
      if (seq === loadSequence) toast(message);
      return;
    }
    show(loader, opener, title);
  }
  function prepare() {
    for (const img of article.querySelectorAll('img')) {
      if (img.closest('a,button,.diagram,eq,eqn')) continue;
      img.tabIndex = 0;
      img.classList.add('zoomable');
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', '查看图片 ' + img.alt);
      img.onclick = () => show(img);
      img.onkeydown = event => {
        if (['Enter', ' '].includes(event.key)) { event.preventDefault(); show(img); }
      };
    }
  }
  return { prepare, openAsset, show };
}
