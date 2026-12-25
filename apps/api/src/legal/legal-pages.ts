import {
  DEACTIVATE_WITHIN_HOURS,
  DELETE_WITHIN_DAYS,
} from '../account-deletion/account-deletion.service';
import { PRIVACY_POLICY } from './privacy-policy';

/** The same address as in the app's legal/PRIVACY_POLICY.md. */
const CONTACT_EMAIL = 'triptrace.st4rk@gmail.com';

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Feelmii</title>
<style>
body{margin:0;background:#FDF0F8;color:#4A1537;font:17px/1.6 system-ui,sans-serif}
main{max-width:42rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
h1{font-size:2rem;line-height:1.2;margin:0 0 .25rem;color:#57053A}
h2{font-size:1.25rem;margin:2.25rem 0 .5rem;color:#57053A}
li{margin:.35rem 0}
a{color:#B8066F}
</style>
</head>
<body><main>
<h1>${title}</h1>
${body}
</main></body>
</html>`;

const DELETED = `<ul>
<li>your account: name, email, password or Google link, photo link and everything in your profile</li>
<li>your moods, feelings, gifts, notifications and the link to your partner</li>
<li>the messages, love notes, photos, voice notes, files and drawings you sent</li>
<li>your phone's notification address and the public half of your chat key</li>
</ul>`;

const escaped = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

/** The few marks our policy uses: headings, list lines, paragraphs and bold. */
function html(markdown: string): string {
  return markdown
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      if (block.startsWith('## ')) return `<h2>${escaped(block.slice(3))}</h2>`;
      if (block.startsWith('- '))
        return `<ul>${block
          .split('\n')
          .map((line) => `<li>${escaped(line.slice(2))}</li>`)
          .join('')}</ul>`;
      return `<p>${escaped(block)}</p>`;
    })
    .join('\n');
}

export const privacyPage = () =>
  page('Privacy policy', html(PRIVACY_POLICY.replace(/^# .*\n/, '')));

/**
 * Where an invite link leads: chats make only web links tappable, not the app's own. The secret stands behind
 * the #, so it never reaches the server or its records; the page hands it to the app.
 */
export const joinPage = () =>
  page(
    'Your partner is waiting',
    `<p>Open this invite in Feelmii to connect the two of you.</p>
<p><a id="open" href="twohearts://pairing" style="display:inline-block;padding:.8rem 1.6rem;border-radius:2rem;background:#B8066F;color:#fff;text-decoration:none;font-weight:700">Open Feelmii</a></p>
<p>Nothing happens? Install Feelmii first, sign in, and tap the link again, or type the code your partner sent you.</p>
<script>
var t=/[#&]t=([A-Za-z0-9_-]{32,128})/.exec(location.hash);
if(t){var a=document.getElementById('open');a.href='twohearts://pairing?t='+t[1];location.replace(a.href)}
</script>`,
  );

export const deleteAccountPage = () =>
  page(
    'Delete your Feelmii account',
    `<h2>In the app</h2>
<ol>
<li>Open Feelmii and go to <strong>Profile</strong>.</li>
<li>Tap <strong>Delete account</strong>.</li>
<li>Send the request.</li>
</ol>
<h2>Without the app</h2>
<p>Write to ${CONTACT_EMAIL} from the email address of your Feelmii account, with the subject "Delete my account".</p>
<h2>What happens then</h2>
<ul>
<li>Within <strong>${DEACTIVATE_WITHIN_HOURS} hours</strong> of your request your account is switched off.</li>
<li>Within <strong>${DELETE_WITHIN_DAYS} days</strong> of your request it is deleted for good. This cannot be undone.</li>
</ul>
<p>We delete:</p>
${DELETED}
<p>What your partner sent stays with them. We keep a short record that you asked and that it was done. More in our <a href="/privacy">privacy policy</a>.</p>`,
  );
