(() => {
  'use strict';
  const root = new URL(document.body.dataset.root, location.href);
  document.querySelector('.gate-brand').href = new URL('index.html', root).href;
  document.querySelector('link[rel="icon"]').href = new URL('assets/favicon.svg', root).href;

  const gate = document.querySelector('#gate');
  const frame = document.querySelector('#journal-frame');
  const form = document.querySelector('#unlock-form');
  const field = document.querySelector('#access-password');
  const showPassword = document.querySelector('#show-password');
  const button = document.querySelector('#unlock-button');
  const status = document.querySelector('#access-status');
  const lockButton = document.querySelector('#lock-button');
  const urls = new Map();

  let journal = null;
  let busy = false;
  let renderNumber = 0;
  let gateExitAnimation = null;

  function bytes(base64) {
    return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  }

  function objectUrl(content, type) {
    const url = URL.createObjectURL(new Blob([content], {type}));
    urls.set(url, url);
    return url;
  }

  function routeFromAddress() {
    const relative = location.pathname.startsWith(root.pathname) ? location.pathname.slice(root.pathname.length) : '';
    return relative || 'index.html';
  }

  function resolveAsset(ref, route) {
    const target = new URL(ref, new URL(route, root));
    if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname)) {
      throw new Error('External asset rejected');
    }
    const key = decodeURIComponent(target.pathname.slice(root.pathname.length));
    const found = journal.assetUrls.get(key);
    if (!found) throw new Error('Missing asset');
    return found;
  }

  function resetPasswordVisibility() {
    field.type = 'password';
    showPassword.setAttribute('aria-pressed', 'false');
    showPassword.setAttribute('aria-label', '显示密码');
  }

  function unpackVaultV2(plaintext) {
    const plainBytes = new Uint8Array(plaintext);
    if (plainBytes.byteLength < 4) throw new Error('Invalid payload');
    const metaLength = new DataView(plainBytes.buffer, plainBytes.byteOffset, 4).getUint32(0, false);
    const bodyOffset = 4 + metaLength;
    if (metaLength === 0 || bodyOffset > plainBytes.byteLength) throw new Error('Invalid payload');
    const meta = JSON.parse(new TextDecoder().decode(plainBytes.subarray(4, bodyOffset)));
    if (meta.version !== 2 || !meta.pages?.['index.html'] || !Array.isArray(meta.assets)) {
      throw new Error('Invalid payload');
    }
    const assetUrls = new Map();
    let cursor = bodyOffset;
    for (const asset of meta.assets) {
      if (
        !asset ||
        typeof asset.path !== 'string' ||
        typeof asset.type !== 'string' ||
        !Number.isInteger(asset.size) ||
        asset.size < 0 ||
        cursor + asset.size > plainBytes.byteLength
      ) {
        throw new Error('Invalid payload');
      }
      assetUrls.set(asset.path, objectUrl(plainBytes.subarray(cursor, cursor + asset.size), asset.type));
      cursor += asset.size;
    }
    if (cursor !== plainBytes.byteLength) throw new Error('Invalid payload');
    return {pages: meta.pages, assetUrls};
  }

  function render(route = 'index.html', hash = '') {
    if (!journal || !Object.hasOwn(journal.pages, route)) route = 'index.html';
    const number = ++renderNumber;
    const doc = new DOMParser().parseFromString(journal.pages[route], 'text/html');
    doc.querySelectorAll('meta[http-equiv="Content-Security-Policy"],base').forEach(el => el.remove());

    const csp = doc.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = "default-src 'none';script-src blob:;style-src blob:;img-src blob:;connect-src 'none';object-src 'none';base-uri 'none';form-action 'none'";
    doc.head.prepend(csp);
    doc.documentElement.dataset.secureFrame = 'true';
    doc.documentElement.dataset.canonicalUrl = new URL(route, root).href;

    doc.querySelectorAll('img[src],script[src],link[href]').forEach(el => {
      const name = el.hasAttribute('src') ? 'src' : 'href';
      el.setAttribute(name, resolveAsset(el.getAttribute(name), route));
    });
    doc.querySelectorAll('[srcset]').forEach(el => {
      const candidates = el.getAttribute('srcset').split(',').map(candidate => {
        const [ref, descriptor] = candidate.trim().split(/\s+/);
        return resolveAsset(ref, route) + (descriptor ? ' ' + descriptor : '');
      });
      el.setAttribute('srcset', candidates.join(', '));
    });
    doc.querySelectorAll('[data-full]').forEach(el => {
      el.dataset.full = resolveAsset(el.dataset.full, route);
    });

    const knownRoutes = Object.keys(journal.pages);
    const bridge = `(() => {
      const route = ${JSON.stringify(route)};
      const targetOrigin = ${JSON.stringify(location.origin)};
      const rootUrl = ${JSON.stringify(root.href)};
      const knownRoutes = new Set(${JSON.stringify(knownRoutes)});
      const send = message => parent.postMessage(message, targetOrigin);
      let routePending = false;
      document.addEventListener('click', event => {
        const link = event.target.closest('a[href]');
        if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0) return;
        if (routePending) { event.preventDefault(); return; }
        const href = link.getAttribute('href');
        const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const rootParsed = new URL(rootUrl);
        const currentUrl = new URL(route, rootUrl);
        const targetUrl = new URL(href, currentUrl);
        if (targetUrl.origin === currentUrl.origin && targetUrl.pathname === currentUrl.pathname) {
          event.preventDefault();
          const target = targetUrl.hash ? document.getElementById(decodeURIComponent(targetUrl.hash.slice(1))) : null;
          if (target) target.scrollIntoView({block:'start',behavior:reducedMotion?'auto':'smooth'});
          else if (!targetUrl.hash) scrollTo({top:0,behavior:reducedMotion?'auto':'smooth'});
          return;
        }
        if (targetUrl.origin !== rootParsed.origin || !targetUrl.pathname.startsWith(rootParsed.pathname)) return;
        const nextRoute = decodeURIComponent(targetUrl.pathname.slice(rootParsed.pathname.length)) || 'index.html';
        if (!knownRoutes.has(nextRoute)) return;
        event.preventDefault();
        routePending = true;
        if (reducedMotion) { send({kind:'journal:navigate',href,route}); return; }
        document.documentElement.classList.add('is-leaving');
        setTimeout(() => send({kind:'journal:navigate',href,route}), 110);
      });
      new MutationObserver(() => send({kind:'journal:modal',open:!!document.querySelector('dialog[open]')})).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
    })();`;

    const script = doc.createElement('script');
    script.src = objectUrl(bridge, 'text/javascript');
    script.defer = true;
    doc.body.append(script);

    frame.onload = () => {
      if (number !== renderNumber) return;
      const destination = hash ? frame.contentDocument.getElementById(decodeURIComponent(hash.slice(1))) : null;
      if (destination) destination.scrollIntoView({block: 'start'});
    };
    frame.srcdoc = '<!doctype html>\n' + doc.documentElement.outerHTML;
    document.title = doc.title;
    gate.hidden = true;
    gateExitAnimation?.cancel();
    gateExitAnimation = null;
    frame.hidden = false;
    lockButton.classList.toggle('is-dark', route === 'posts/christmas-tree.html');
    lockButton.hidden = false;
  }

  showPassword.addEventListener('click', () => {
    const reveal = field.type === 'password';
    field.type = reveal ? 'text' : 'password';
    showPassword.setAttribute('aria-pressed', String(reveal));
    showPassword.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
    field.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    if (location.protocol === 'file:') {
      status.textContent = '请通过本地预览服务或网站链接打开（不支持直接双击打开加密 HTML）。';
      return;
    }
    if (!crypto.subtle) {
      status.textContent = '当前浏览器无法安全解锁，请使用新版浏览器。';
      return;
    }

    const submittedPassword = field.value;
    busy = true;
    field.disabled = true;
    showPassword.disabled = true;
    button.disabled = true;
    button.querySelector('span').textContent = '正在解锁…';
    status.textContent = '正在解锁…';
    status.classList.add('is-working');

    try {
      const response = await fetch(new URL('vault.json', root), {cache: 'no-store'});
      if (!response.ok) throw new Error('Network');
      const config = await response.json();
      if (config.enabled === false) {
        status.textContent = '暂未开放访问。';
        return;
      }
      if (config.version !== 2 || config.iterations < 200000 || config.iterations > 1000000 || config.file !== 'journal.bin') {
        throw new Error('Invalid configuration');
      }

      const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(submittedPassword), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey(
        {name: 'PBKDF2', salt: bytes(config.salt), iterations: config.iterations, hash: 'SHA-256'},
        material,
        {name: 'AES-GCM', length: 256},
        false,
        ['decrypt']
      );

      const encrypted = await fetch(new URL(config.file, root), {cache: 'no-store'});
      if (!encrypted.ok) throw new Error('Network');

      const plaintext = await crypto.subtle.decrypt(
        {name: 'AES-GCM', iv: bytes(config.iv), additionalData: new TextEncoder().encode('cloudscape-journal-v2'), tagLength: 128},
        key,
        await encrypted.arrayBuffer()
      );
      journal = unpackVaultV2(plaintext);
      field.value = '';
      resetPasswordVisibility();
      status.textContent = '';

      if (!matchMedia('(prefers-reduced-motion: reduce)').matches && gate.animate) {
        gateExitAnimation = gate.animate(
          [{opacity: 1, transform: 'translateY(0)'}, {opacity: 0, transform: 'translateY(-5px)'}],
          {duration: 150, easing: 'ease-in', fill: 'forwards'}
        );
        await gateExitAnimation.finished;
      }
      render(routeFromAddress(), location.hash);
    } catch (error) {
      status.textContent = error.name === 'OperationError' ? '密码不正确，请重新输入。' : '暂时无法打开，请检查网络后重试。';
      field.focus();
      field.select();
    } finally {
      busy = false;
      field.disabled = false;
      showPassword.disabled = false;
      button.disabled = false;
      button.querySelector('span').textContent = '进入手记';
      status.classList.remove('is-working');
      if (!gate.hidden && status.textContent) {
        field.focus();
        field.select();
      }
    }
  });

  addEventListener('message', event => {
    if (!journal || event.source !== frame.contentWindow || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.kind === 'journal:modal') {
      lockButton.hidden = !!message.open;
      return;
    }
    if (message?.kind !== 'journal:navigate' || typeof message.href !== 'string' || typeof message.route !== 'string') return;
    const next = new URL(message.href, new URL(message.route, root));
    if (next.origin !== root.origin || !next.pathname.startsWith(root.pathname)) return;
    const route = decodeURIComponent(next.pathname.slice(root.pathname.length)) || 'index.html';
    if (!Object.hasOwn(journal.pages, route)) return;
    history.pushState(null, '', next.pathname + next.hash);
    render(route, next.hash);
  });

  addEventListener('popstate', () => {
    if (journal) render(routeFromAddress(), location.hash);
  });

  lockButton.addEventListener('click', () => {
    ++renderNumber;
    frame.onload = null;
    frame.srcdoc = '';
    frame.hidden = true;
    lockButton.hidden = true;
    lockButton.classList.remove('is-dark');
    gateExitAnimation?.cancel();
    gateExitAnimation = null;
    for (const url of urls.keys()) URL.revokeObjectURL(url);
    urls.clear();
    journal = null;
    gate.hidden = false;
    status.textContent = '';
    field.value = '';
    resetPasswordVisibility();
    document.title = 'Cloudscape_Journal · 访问密码';
    field.focus();
  });

  button.disabled = false;
})();
