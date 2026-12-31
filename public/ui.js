const form = document.querySelector('form');
const message = document.querySelector('[role=status]');
const error = document.querySelector('#error');
const sections = [...document.querySelectorAll('section')];
const fullName = document.querySelector('#fullname');
if (fullName)
  fetch('/api/name')
    .then((res) => res.json())
    .then(({ name, initials }) => {
      fullName.textContent = name ?? '';
      for (const el of document.querySelectorAll('.initials'))
        el.textContent = initials;
    })
    .catch(() => {});
const account = document.querySelector('#account');
if (account) {
  const menu = document.querySelector('#account-menu');
  const show = (open) => {
    menu.hidden = !open;
    account.setAttribute('aria-expanded', String(open));
  };
  account.onclick = () => show(menu.hidden);
  document.addEventListener('click', (event) => {
    if (!account.parentElement.contains(event.target)) show(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden) return;
    show(false);
    account.focus();
  });
  // Without a Yalemoji, show initials on a plain background.
  const onMissing = (img, fallback) => {
    if (img.complete && !img.naturalWidth) fallback();
    else img.onerror = fallback;
  };
  const backdrop = menu.querySelector('.backdrop');
  onMissing(backdrop, () => backdrop.remove());
  for (const avatar of account.parentElement.querySelectorAll('.avatar'))
    onMissing(avatar, () => {
      avatar.nextElementSibling.hidden = false;
      avatar.remove();
    });
}
const selectAll = document.querySelector('#select-all');
function sync() {
  if (!form) return;
  const boxes = [...form.querySelectorAll('section input')];
  const products = boxes.filter((box) => box.name === 'product');
  for (const product of products)
    product.closest('section').querySelector('fieldset').disabled =
      !product.checked;
  selectAll.checked = boxes.every((box) => box.checked);
  selectAll.indeterminate =
    !selectAll.checked && products.some((box) => box.checked);
  if (form.dataset.first === 'true')
    form.querySelector('.primary').textContent = products.every(
      (box) => box.checked,
    )
      ? 'Connect all'
      : 'Connect selected';
}
if (selectAll)
  selectAll.onchange = () => {
    // Clearing only turns products off, so their permission choices survive.
    for (const box of form.querySelectorAll('section input'))
      if (selectAll.checked || box.name === 'product')
        box.checked = selectAll.checked;
    sync();
  };
for (const section of sections) {
  const toggle = section.querySelector('[name=product]');
  const group = section.querySelector('fieldset');
  const button = section.querySelector('button');
  button.onclick = () => {
    group.hidden = !group.hidden;
    button.setAttribute('aria-expanded', String(!group.hidden));
  };
  const scopes = [...group.querySelectorAll('input')];
  toggle.onchange = () => {
    if (toggle.checked && !scopes.some((scope) => scope.checked))
      for (const scope of scopes) scope.checked = true;
    sync();
  };
  // Clearing permissions leaves the product on: it receives without sharing.
  group.onchange = sync;
}
sync();
async function save(products) {
  if (document.body.ariaBusy === 'true') return;
  document.body.ariaBusy = 'true';
  error.textContent = '';
  message.textContent = products ? 'Saving changes…' : 'Signing out…';
  try {
    const response = await fetch(products ? '/api/grants' : '/api/logout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tether-revision': document.body.dataset.revision,
      },
      body: JSON.stringify({ products }),
    });
    if (!response.ok) {
      error.textContent =
        response.status === 409
          ? 'Your permissions changed. Reload the page to review them.'
          : response.status === 401
            ? 'Your session expired. Reload to sign in.'
            : 'Could not save. Reload and try again.';
      return;
    }
    location.replace(products ? '/connected' : '/signed-out');
  } catch {
    error.textContent = 'Connection failed. Check your network and try again.';
  } finally {
    message.textContent = '';
    document.body.ariaBusy = 'false';
  }
}
document.querySelector('#logout')?.addEventListener('click', () => save());
if (form && form.dataset.callback === 'false')
  form.onsubmit = (event) => {
    event.preventDefault();
    save(
      sections.map((el) => {
        const toggle = el.querySelector('[name=product]');
        return {
          id: toggle.value,
          enabled: toggle.checked,
          scopes: toggle.checked
            ? [...el.querySelectorAll('fieldset input:checked')].map((b) =>
                b.name === 'all' ? 'all' : b.value,
              )
            : [],
        };
      }),
    );
  };
