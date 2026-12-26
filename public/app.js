(function () {
  'use strict';

  const CART_KEY = 'raya_cart_v1';
  const WAITING_TOKEN_KEY = 'raya_waiting_token';

  function getCart() {
    try {
      const raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((item) => item && item.variantId && Number.isInteger(Number(item.quantity)) && Number(item.quantity) > 0)
        .map((item) => ({ variantId: String(item.variantId), quantity: Number(item.quantity) }));
    } catch {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    updateCartCount();
  }

  function updateCartCount() {
    const countEl = document.querySelector('[data-cart-count]');
    if (!countEl) return;
    countEl.textContent = String(getCart().reduce((total, item) => total + item.quantity, 0));
  }

  function addToCart(variantId, quantity = 1) {
    const id = String(variantId || '');
    const qty = Math.max(1, Math.floor(Number(quantity) || 1));
    if (!id) return false;
    const cart = getCart();
    const existing = cart.find((item) => item.variantId === id);
    if (existing) existing.quantity += qty;
    else cart.push({ variantId: id, quantity: qty });
    saveCart(cart);
    return true;
  }

  function setCart(cart) {
    saveCart(cart);
  }

  function showToast(message, type = 'success') {
    let toast = document.querySelector('.toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'toast';
      document.body.appendChild(toast);
    }
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }

  function formatMoney(value) {
    return `RM ${Number(value || 0).toLocaleString('en-MY', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  async function postJSON(url, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    return { response, payload };
  }

  function initCountdown() {
    const root = document.querySelector('[data-countdown]');
    if (!root) return;
    const target = new Date(root.dataset.target);
    const salesOpen = root.dataset.salesOpen === 'true';
    const units = {
      days: root.querySelector('[data-unit="days"]'),
      hours: root.querySelector('[data-unit="hours"]'),
      minutes: root.querySelector('[data-unit="minutes"]'),
      seconds: root.querySelector('[data-unit="seconds"]')
    };
    const status = document.querySelector('[data-drop-role="status"]');

    function pad(value) {
      return String(Math.max(0, value)).padStart(2, '0');
    }

    function tick() {
      const diff = target.getTime() - Date.now();
      if (diff <= 0) {
        Object.values(units).forEach((unit) => { if (unit) unit.textContent = '00'; });
        if (status) {
          status.textContent = salesOpen
            ? 'Drop sedang berjalan. Jualan terbuka untuk katalog ini.'
            : 'Drop telah tamat. Jualan sedang ditutup.';
        }
        return;
      }
      const seconds = Math.floor(diff / 1000);
      const values = {
        days: Math.floor(seconds / 86400),
        hours: Math.floor((seconds % 86400) / 3600),
        minutes: Math.floor((seconds % 3600) / 60),
        seconds: seconds % 60
      };
      Object.entries(units).forEach(([key, unit]) => { if (unit) unit.textContent = pad(values[key]); });
      if (status) {
        status.textContent = salesOpen
          ? `Drop akan bermula dalam ${Math.floor(diff / 60000)} minit.`
          : `Timer pelancaran: ${pad(values.days)} hari ${pad(values.hours)} jam ${pad(values.minutes)} minit.`;
      }
    }

    tick();
    window.setInterval(tick, 1000);
  }

  function initProductPage() {
    const form = document.getElementById('variant-form');
    if (!form) return;

    const select = document.getElementById('variantSelect');
    const quantity = document.getElementById('quantity');
    const stockLabel = document.getElementById('variantStock');
    const addButton = document.getElementById('addToCart');
    const note = document.getElementById('addToCartNote');

    function selectedOption() {
      return select ? select.selectedOptions[0] : null;
    }

    function refresh() {
      const option = selectedOption();
      const stock = option ? Number(option.dataset.stock || 0) : 0;
      if (stockLabel) {
        stockLabel.textContent = stock > 0 ? `Stok: ${stock}` : 'Stok: 0 — sold out';
      }
      if (quantity) {
        const max = Math.max(1, stock);
        quantity.max = String(max);
        if (Number(quantity.value) > max) quantity.value = String(max);
        if (Number(quantity.value) < 1) quantity.value = '1';
      }
      if (addButton) addButton.disabled = !option || stock <= 0;
      if (note && note.dataset.permanent) note.textContent = note.dataset.permanent;
    }

    if (select) {
      select.addEventListener('change', () => {
        if (note) {
          note.dataset.permanent = 'false';
          note.textContent = '';
        }
        refresh();
      });
    }
    if (quantity) quantity.addEventListener('input', refresh);
    refresh();

    if (addButton) {
      addButton.addEventListener('click', () => {
        const option = selectedOption();
        if (!option || Number(option.dataset.stock || 0) <= 0) {
          showToast('Varian ini telah sold out.', 'error');
          return;
        }
        const qty = Math.max(1, Math.floor(Number(quantity.value) || 1));
        if (qty > Number(option.dataset.stock)) {
          showToast('Stok tidak mencukupi untuk varian ini.', 'error');
          return;
        }
        if (addToCart(option.value, qty)) {
          if (note) {
            note.dataset.permanent = 'true';
            note.textContent = `Ditambah kepada keranjang (${qty}).`;
          }
          showToast('Ditambah kepada keranjang.');
          updateCartCount();
        }
      });
    }

    document.querySelectorAll('[data-gallery-image]').forEach((button) => {
      button.addEventListener('click', () => {
        const main = document.getElementById('galleryMain');
        if (main) main.src = button.dataset.galleryImage;
        document.querySelectorAll('[data-gallery-image]').forEach((item) => item.setAttribute('aria-pressed', 'false'));
        button.setAttribute('aria-pressed', 'true');
      });
    });
  }

  function cartLineElement(line) {
    const wrapper = document.createElement('div');
    wrapper.className = 'cart-line';

    const media = document.createElement('div');
    media.className = 'cart-line-media';
    const img = document.createElement('img');
    img.src = line.image;
    img.alt = line.product.name;
    media.appendChild(img);

    const info = document.createElement('div');
    info.className = 'cart-line-info';
    const title = document.createElement('strong');
    title.textContent = line.product.name;
    const variant = document.createElement('span');
    variant.className = 'muted';
    variant.textContent = `${line.variantLabel}${line.available ? '' : ' · TIADA STOK'}`;
    info.append(title, variant);

    const quantity = document.createElement('label');
    quantity.className = 'cart-quantity';
    quantity.textContent = 'Kuantiti';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(Math.max(1, line.stockQuantity));
    input.value = String(line.quantity);
    input.dataset.variantId = line.variantId;
    quantity.appendChild(input);

    const total = document.createElement('strong');
    total.className = 'cart-line-total';
    total.textContent = formatMoney(line.lineTotal);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-ghost button-small';
    remove.textContent = 'Buang';
    remove.dataset.removeVariant = line.variantId;

    const actions = document.createElement('div');
    actions.className = 'cart-line-actions';
    actions.append(quantity, remove);

    wrapper.append(media, info, actions, total);
    return wrapper;
  }

  async function loadCartLines() {
    const content = document.getElementById('cartContent');
    if (!content) return;
    const cart = getCart();
    if (cart.length === 0) {
      content.innerHTML = '<div class="card empty-state"><h3>Keranjang kosong</h3><p>Tambah produk dari katalog untuk memulakan.</p><a class="button button-primary" href="/#katalog">Lihat produk</a></div>';
      const link = document.getElementById('checkoutLink');
      if (link) link.style.display = 'none';
      return;
    }
    content.innerHTML = '<div class="card loading-card">Memuatkan keranjang...</div>';
    const { response, payload } = await postJSON('/api/cart', { items: cart });
    if (!response.ok) {
      content.innerHTML = `<div class="card alert alert-error">${payload.error || 'Keranjang tidak boleh dimuatkan.'}</div>`;
      return;
    }
    content.replaceChildren(...payload.items.map(cartLineElement));
    const link = document.getElementById('checkoutLink');
    if (link) link.style.display = '';
  }

  function initCartPage() {
    if (!document.querySelector('[data-cart-page]')) return;
    updateCartCount();
    loadCartLines();

    document.getElementById('cartContent')?.addEventListener('input', (event) => {
      const input = event.target.closest('input[type="number"]');
      if (!input || !input.dataset.variantId) return;
      window.clearTimeout(initCartPage.timer);
      initCartPage.timer = window.setTimeout(async () => {
        const qty = Math.max(1, Math.floor(Number(input.value) || 1));
        const cart = getCart().map((item) => item.variantId === input.dataset.variantId ? { ...item, quantity: qty } : item);
        saveCart(cart);
        await loadCartLines();
      }, 300);
    });

    document.getElementById('cartContent')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-variant]');
      if (!button) return;
      const cart = getCart().filter((item) => item.variantId !== button.dataset.removeVariant);
      saveCart(cart);
      loadCartLines();
      showToast('Dihui dari keranjang.');
    });
  }

  function renderCheckoutLines(lines) {
    const container = document.getElementById('cartLines');
    if (!container) return;
    container.replaceChildren();
    lines.forEach((line) => {
      const row = document.createElement('div');
      row.className = 'summary-line';
      const left = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = line.product.name;
      const meta = document.createElement('span');
      meta.className = 'muted';
      meta.textContent = `${line.quantity} × ${line.variantLabel}`;
      left.append(name, meta);
      const price = document.createElement('strong');
      price.textContent = formatMoney(line.lineTotal);
      row.append(left, price);
      container.appendChild(row);
    });
  }

  function updateTotals(totals) {
    const map = {
      subtotal: totals.subtotal,
      discount: `-${totals.discount}`,
      shipping: totals.shipping,
      total: totals.total
    };
    Object.entries(map).forEach(([key, value]) => {
      const node = document.querySelector(`[data-total="${key}"]`);
      if (node) node.textContent = formatMoney(value);
    });
  }

  async function fetchQuote(state, postcode, couponCode) {
    const { response, payload } = await postJSON('/api/cart/quote', {
      items: getCart(),
      state,
      postcode: postcode || undefined,
      couponCode: couponCode || null
    });
    return { response, payload };
  }

  function initCheckoutPage() {
    const page = document.querySelector('[data-checkout-page]');
    if (!page) return;

    const form = document.getElementById('checkout-form');
    const errorBox = document.getElementById('checkoutError');
    const couponInput = document.getElementById('couponCode');
    const couponMessage = document.getElementById('couponMessage');
    const submit = document.getElementById('placeOrder');
    const tokenFromPage = page.dataset.defaultToken || '';

    let quote = null;
    let settings = null;

    function showError(message) {
      if (!errorBox) return;
      errorBox.textContent = message;
      errorBox.hidden = !message;
    }

    function currentSettings() {
      return {
        state: form.state.value.trim(),
        postcode: form.postcode.value.trim(),
        couponCode: couponInput.value.trim()
      };
    }

    async function refreshQuote() {
      const { state, postcode, couponCode } = currentSettings();
      const { response, payload } = await fetchQuote(state, postcode, couponCode);
      if (!response.ok) {
        if (payload.code === 'COUPON_ERROR') {
          if (couponMessage) couponMessage.textContent = payload.error;
        } else {
          showError(payload.error || 'Tidak dapat mengira kiraan.');
        }
        return null;
      }
      showError('');
      quote = payload;
      renderCheckoutLines(payload.items);
      updateTotals(payload.totals);
      if (couponMessage) {
        couponMessage.textContent = payload.coupon
          ? `Kod diskaun ${payload.coupon.code} digunakan: -${formatMoney(payload.totals.discount)}.`
          : (couponCode ? 'Kod diskaun tidak sah.' : '');
      }
      if (couponMessage && !couponCode) couponMessage.textContent = '';
      const note = document.getElementById('quoteNote');
      if (note) {
        note.textContent = payload.totals.shipping === '0.00'
          ? 'Pos percuma untuk kiraan ini.'
          : 'Pos dikira automatik ikut negeri, berat, dan diskaun.';
      }
      return payload;
    }

    async function load() {
      const cart = getCart();
      if (cart.length === 0) {
        showError('Keranjang kosong. Sila tambah produk dahulu.');
        if (submit) submit.disabled = true;
        return;
      }
      const settingsResponse = await fetch('/api/settings');
      settings = settingsResponse.ok ? await settingsResponse.json() : null;

      if (settings?.waitingRoomEnabled) {
        const token = sessionStorage.getItem(WAITING_TOKEN_KEY) || tokenFromPage;
        if (!token) {
          window.location.href = '/waiting';
          return;
        }
        page.dataset.token = token;
      }

      const ok = await refreshQuote();
      if (!ok) submit.disabled = true;
    }

    if (submit) submit.addEventListener('click', async (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      showError('');
      if (!quote) {
        const refreshed = await refreshQuote();
        if (!refreshed) return;
      }
      submit.disabled = true;
      submit.textContent = 'Memproses...';

      const waitingToken = settings?.waitingRoomEnabled ? (sessionStorage.getItem(WAITING_TOKEN_KEY) || page.dataset.token || null) : null;
      const body = {
        customer: {
          name: form.customerName.value.trim(),
          email: form.customerEmail.value.trim(),
          phone: form.customerPhone.value.trim()
        },
        address: {
          address_line1: form.addressLine1.value.trim(),
          address_line2: form.addressLine2.value.trim(),
          city: form.city.value.trim(),
          postcode: form.postcode.value.trim(),
          state: form.state.value
        },
        items: getCart(),
        couponCode: couponInput.value.trim() || null,
        waitingToken
      };

      const { response, payload } = await postJSON('/api/checkout', body);
      if (response.ok) {
        sessionStorage.removeItem(WAITING_TOKEN_KEY);
        saveCart([]);
        window.location.href = payload.payment?.redirectUrl || payload.orderUrl;
        return;
      }

      submit.disabled = false;
      submit.textContent = 'Tambah ke pesanan & bayar FPX';
      if (payload.code === 'WAITING_REQUIRED') {
        window.location.href = '/waiting';
        return;
      }
      showError(payload.error || 'Tidak dapat membuat pesanan.');
    });

    [form.state, form.postcode, couponInput].forEach((element) => {
      if (!element) return;
      element.addEventListener('change', () => { refreshQuote(); });
      element.addEventListener('input', () => {
        if (element === couponInput) return;
        window.clearTimeout(initCheckoutPage.quoteTimer);
        initCheckoutPage.quoteTimer = window.setTimeout(refreshQuote, 350);
      });
    });

    document.getElementById('applyCoupon')?.addEventListener('click', async () => {
      await refreshQuote();
    });

    load();
  }

  function initWaitingPage() {
    const page = document.querySelector('[data-waiting-page]');
    if (!page) return;

    const positionEl = document.getElementById('waitingPosition');
    const messageEl = document.getElementById('waitingMessage');
    const restart = document.getElementById('restartWaiting');
    let token = new URLSearchParams(window.location.search).get('token') || sessionStorage.getItem(WAITING_TOKEN_KEY);
    let polling = null;

    function setPosition(text) {
      if (positionEl) positionEl.textContent = text;
    }

    function setMessage(text) {
      if (messageEl) messageEl.textContent = text;
    }

    async function enter() {
      setMessage('Menambah anda kepada giliran...');
      const { response, payload } = await postJSON('/api/waiting/enter', {});
      if (!response.ok) {
        setMessage(payload.error || 'Tidak dapat masuk ruang tunggu.');
        return;
      }
      if (payload.admitted) {
        window.location.href = '/checkout';
        return;
      }
      token = payload.token;
      sessionStorage.setItem(WAITING_TOKEN_KEY, token);
      setPosition(`Giliran ${payload.position}`);
      setMessage('Sila tunggu. Halaman ini akan secara automatik membuka check-out apabila giliran anda tiba.');
      poll();
    }

    async function poll() {
      if (!token) return;
      try {
        const response = await fetch(`/api/waiting/${encodeURIComponent(token)}`);
        const payload = await response.json();
        if (response.ok && payload.status === 'admitted') {
          sessionStorage.setItem(WAITING_TOKEN_KEY, token);
          window.location.href = `/checkout?token=${encodeURIComponent(token)}`;
          return;
        }
        if (response.ok && payload.status === 'waiting') {
          setPosition(`Giliran ${payload.position}`);
          setMessage('Sila tunggu. Anda akan dialihkan secara automatik.');
        }
      } catch {
        setMessage('Koneksi terputus. Sila semak sampingan anda.');
      }
      polling = window.setTimeout(poll, 2000);
    }

    restart?.addEventListener('click', () => {
      window.clearTimeout(polling);
      token = null;
      sessionStorage.removeItem(WAITING_TOKEN_KEY);
      enter();
    });

    enter();
  }

  function initMockPayPage() {
    const page = document.querySelector('[data-mock-page]');
    if (!page) return;

    const code = page.dataset.orderCode;
    const token = page.dataset.orderToken;
    const statusEl = document.getElementById('mockStatus');
    const messageEl = document.getElementById('mockMessage');
    const paidButton = document.getElementById('simulatePaid');
    const failedButton = document.getElementById('simulateFailed');

    async function refresh() {
      const response = await fetch(`/api/orders/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}`);
      if (!response.ok) return false;
      const order = await response.json();
      if (statusEl) statusEl.textContent = order.status === 'pending_payment' ? 'menunggu pembayaran' : order.status;
      if (order.status !== 'pending_payment') {
        messageEl.textContent = order.status === 'paid' ? 'Pembayaran berjaya. Membuka resit...' : 'Pembayaran tidak berjaya.';
        window.setTimeout(() => {
          window.location.href = `/orders/${encodeURIComponent(order.orderCode)}?token=${encodeURIComponent(token)}`;
        }, 1200);
        return false;
      }
      return true;
    }

    async function simulate(outcome) {
      if (paidButton) paidButton.disabled = true;
      if (failedButton) failedButton.disabled = true;
      messageEl.textContent = 'Menghantar webhook mock...';
      const { response, payload } = await postJSON(`/api/orders/${encodeURIComponent(code)}/mock-payment`, { outcome, token });
      if (!response.ok) {
        messageEl.textContent = payload.error || 'Gagal memulangkan webhook mock.';
        if (paidButton) paidButton.disabled = false;
        if (failedButton) failedButton.disabled = false;
        return;
      }
      if (payload.order?.status === 'paid') {
        messageEl.textContent = 'Pembayaran berjaya. Membuka resit...';
        window.setTimeout(() => {
          window.location.href = `/orders/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}`;
        }, 800);
      } else if (payload.order?.status === 'cancelled') {
        messageEl.textContent = 'Pembayaran gagal. Stok telah dikembalikan. Sila buat pesanan baharu.';
        if (paidButton) paidButton.disabled = false;
        if (failedButton) failedButton.disabled = false;
      } else {
        messageEl.textContent = 'Webhook diterima, menyiapkan status...';
        window.setTimeout(refresh, 800);
      }
    }

    paidButton?.addEventListener('click', () => simulate('paid'));
    failedButton?.addEventListener('click', () => simulate('failed'));
    refresh();
  }

  function initOrderPage() {
    const page = document.querySelector('[data-order-page]');
    if (!page) return;

    const code = page.dataset.orderCode;
    const token = page.dataset.orderToken;
    const statusBadge = document.getElementById('orderStatusBadge');
    const paymentBadge = document.getElementById('paymentStatusBadge');
    const reference = document.getElementById('paymentReference');
    const alerts = document.getElementById('orderAlerts');
    let timer = null;

    const statusLabels = {
      pending_payment: 'Menunggu pembayaran',
      paid: 'Dibayar',
      cancelled: 'Dibatalkan',
      failed: 'Gagal',
      refunded: 'Refaham',
      refund_pending: 'Menunggu semakan/refund'
    };

    const paymentLabels = {
      pending: 'FPX pending',
      paid: 'FPX dibayar',
      failed: 'FPX gagal',
      refunded: 'FPX refaham'
    };

    function setBadge(badge, text, tone) {
      if (!badge) return;
      badge.textContent = text;
      badge.className = `badge ${tone || ''}`.trim();
    }

    async function poll() {
      try {
        const response = await fetch(`/api/orders/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}`);
        if (!response.ok) return;
        const order = await response.json();
        if (statusBadge) {
          const tone = order.status === 'paid' ? 'badge-paid' : order.status === 'pending_payment' ? 'badge-pending' : '';
          setBadge(statusBadge, statusLabels[order.status] || order.status, tone);
        }
        if (paymentBadge) {
          const tone = order.paymentStatus === 'paid' ? 'badge-paid' : order.paymentStatus === 'refunded' ? 'badge-paid' : '';
          setBadge(paymentBadge, paymentLabels[order.paymentStatus] || order.paymentStatus, tone);
        }
        if (reference) reference.textContent = order.paymentReference || 'Belum ada';
        if (alerts && order.status !== 'pending_payment' && order.status !== 'refund_pending') {
          const alert = document.createElement('div');
          alert.className = `alert ${order.status === 'paid' ? 'alert-info' : 'alert-warning'}`;
          alert.textContent = order.status === 'paid'
            ? 'Pembayaran FPX telah disahkan. Terima kasih.'
            : (order.failureReason || 'Pesanan ini tidak lagi menunggu pembayaran.');
          alerts.replaceChildren(alert);
        }
      } catch {
        // Keep polling; the page remains usable.
      }
    }

    if (page.dataset.orderStatus === 'pending_payment') {
      timer = window.setInterval(poll, 3000);
      poll();
    }

    document.getElementById('printReceipt')?.addEventListener('click', () => window.print());
  }

  document.addEventListener('DOMContentLoaded', () => {
    updateCartCount();
    initCountdown();
    initProductPage();
    initCartPage();
    initCheckoutPage();
    initWaitingPage();
    initMockPayPage();
    initOrderPage();
  });
})();