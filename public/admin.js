(function () {
  'use strict';

  function confirmForm(form, event) {
    const message = form.dataset.confirm;
    if (message && !window.confirm(message)) {
      event.preventDefault();
    }
  }

  document.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-confirm]');
    if (form) confirmForm(form, event);
  });

  function clearVariantRow(row) {
    row.querySelectorAll('input, select, textarea').forEach((field) => {
      if (field.type === 'checkbox') field.checked = false;
      else if (field.tagName === 'SELECT') field.value = '1';
      else field.value = '';
    });
    const id = row.querySelector('input[name="variant_id[]"]');
    if (id) id.value = '';
    const del = row.querySelector('input[name="variant_delete[]"]');
    if (del) del.value = '';
    const family = row.querySelector('input[name="variant_family[]"]');
    if (family) family.value = '';
    const active = row.querySelector('select[name="variant_active[]"]');
    if (active) active.value = '1';
    const weight = row.querySelector('input[name="variant_weight[]"]');
    if (weight) weight.value = '600';
  }

  function initVariantEditors() {
    const container = document.getElementById('variantEditor');
    if (!container) return;

    document.getElementById('addVariant')?.addEventListener('click', () => {
      const template = container.querySelector('.variant-editor');
      if (!template) return;
      const row = template.cloneNode(true);
      clearVariantRow(row);
      container.appendChild(row);
      const index = container.querySelectorAll('.variant-editor').length - 1;
      const family = row.querySelector('input[name="variant_family[]"]');
      if (family) family.value = String(index);
    });

    container.addEventListener('click', (event) => {
      if (!event.target.closest('[data-remove-variant]')) return;
      const row = event.target.closest('.variant-editor');
      if (!row) return;
      row.remove();
      if (container.querySelectorAll('.variant-editor').length === 0) {
        document.getElementById('addVariant')?.click();
      }
    });
  }

  function initImageUpload() {
    const button = document.getElementById('uploadImage');
    const input = document.getElementById('imageUpload');
    const message = document.getElementById('uploadMessage');
    const images = document.querySelector('textarea[name="image_urls"]');
    if (!button || !input || !images) return;

    button.addEventListener('click', async () => {
      if (!input.files || input.files.length === 0) {
        message.textContent = 'Pilih fail imej dahulu.';
        return;
      }
      message.textContent = 'Mengunggah...';
      const form = new FormData();
      form.append('image', input.files[0]);
      try {
        const response = await fetch('/admin/uploads', { method: 'POST', body: form });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Unggahan gagal.');
        images.value = `${images.value.trimEnd() ? images.value.trimEnd() + '\n' : ''}${payload.url}`;
        message.textContent = 'Imej ditambah senarai. Simpan produk untuk menyimpan.';
        input.value = '';
      } catch (error) {
        message.textContent = error.message;
      }
    });
  }

  function initProductForm() {
    if (!document.getElementById('variantEditor')) return;
    initVariantEditors();
    initImageUpload();
  }

  if (document.querySelector('#variantEditor')) initProductForm();
})();