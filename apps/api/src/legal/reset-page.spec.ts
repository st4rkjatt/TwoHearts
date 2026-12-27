import { resetPasswordPage, termsPage } from './legal-pages';
import { TERMS_VERSION } from './terms';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The page's own script with a made-up browser around it. */
function open(hash: string, status = 200) {
  const script = resetPasswordPage().match(/<script>([\s\S]*)<\/script>/)![1]!;
  const elements = new Map<string, Record<string, unknown>>();
  const at = (id: string) => {
    if (!elements.has(id)) elements.set(id, { hidden: id !== 'ask', value: '', textContent: '' });
    return elements.get(id)!;
  };
  let submit: (event: { preventDefault: () => void }) => void = () => undefined;
  at('form').addEventListener = (_: string, listener: typeof submit) => (submit = listener);
  const location = { hash, pathname: '/reset-password' };
  const history = { replaceState: jest.fn() };
  const fetch = jest.fn<Promise<{ ok: boolean; status: number }>, [string, { body: string }]>(
    async () => ({ ok: status < 300, status }),
  );
  new Function('location', 'history', 'document', 'fetch', script)(
    location,
    history,
    { getElementById: at },
    fetch,
  );
  const send = async (one: string, two: string) => {
    at('one').value = one;
    at('two').value = two;
    submit({ preventDefault: () => undefined });
    await tick();
  };
  const shown = () => ['ask', 'done', 'old'].filter((id) => !at(id).hidden);
  return { at, history, fetch, send, shown };
}

describe('the page a password letter opens', () => {
  const hash = `#t=${'a'.repeat(43)}`;

  it('takes the secret out of the address at once, and sends it only with the new password', async () => {
    const page = open(hash);
    expect(page.history.replaceState).toHaveBeenCalledWith(null, '', '/reset-password');
    expect(page.fetch).not.toHaveBeenCalled();
    await page.send('LongEnough1234', 'Different12345');
    expect(page.fetch).not.toHaveBeenCalled();
    await page.send('LongEnough1234', 'LongEnough1234');
    const [address, { body }] = page.fetch.mock.calls[0]!;
    expect(address).toBe('/auth/reset-password');
    expect(JSON.parse(body)).toEqual({ token: 'a'.repeat(43), newPassword: 'LongEnough1234' });
    expect(page.shown()).toEqual(['done']);
  });

  it('says so when the link is over or was never whole, and lets one try again after a fault', async () => {
    expect(open('').shown()).toEqual(['old']);
    const over = open(hash, 401);
    await over.send('LongEnough1234', 'LongEnough1234');
    expect(over.shown()).toEqual(['old']);
    const busy = open(hash, 429);
    await busy.send('LongEnough1234', 'LongEnough1234');
    expect(busy.shown()).toEqual(['ask']);
    expect(busy.at('save').disabled).toBe(false);
  });
});

it('shows the terms with no mark-up left in them', () => {
  expect(termsPage()).toContain('Block and report');
  expect(termsPage()).not.toMatch(/\*\*|\n- |## /);
  expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
