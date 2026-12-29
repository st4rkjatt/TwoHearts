import {
  DEACTIVATE_WITHIN_HOURS,
  DELETE_WITHIN_DAYS,
} from '../account-deletion/account-deletion.service';
import { CONTACT_EMAIL } from './contact';
import { PRIVACY_POLICY } from './privacy-policy';
import { TERMS } from './terms';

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
<li>the list of people you blocked, the reports you sent and your feedback</li>
<li>our notes about you, and the IP addresses and phones we noted for your account</li>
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

export const termsPage = () => page('Terms of use', html(TERMS.replace(/^# .*\n/, '')));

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

/**
 * Where the letter for a forgotten password leads, on any phone or computer. The secret stands behind
 * the #: it goes to the server only together with the new password, and not into any record.
 */
export const resetPasswordPage = () =>
  page(
    'Choose a new password',
    `<div id="ask">
<p>Use at least 12 characters.</p>
<form id="form">
<p><label for="one">New password</label><br><input id="one" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></p>
<p><label for="two">The same again</label><br><input id="two" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></p>
<p id="wrong" role="alert"></p>
<p><button id="save" type="submit">Save password</button></p>
</form>
<p>A new password brings back your account and signs out every phone. It cannot bring back old locked messages on a new phone: their key was only ever on your old phone.</p>
</div>
<div id="done" hidden><h2>Your password is changed</h2><p>Open Feelmii and sign in with it.</p></div>
<div id="old" hidden><h2>This link no longer works</h2><p>A link works once, for 30 minutes. In Feelmii tap <strong>Forgot password?</strong> to get a new one.</p></div>
<style>input{font:inherit;padding:.7rem .9rem;width:100%;box-sizing:border-box;border:1px solid #C98AB2;border-radius:.8rem}button{font:inherit;font-weight:700;padding:.8rem 1.6rem;border:0;border-radius:2rem;background:#B8066F;color:#fff}#wrong{color:#A3123A;min-height:1.6em}</style>
<script>
(function(){
var at=function(id){return document.getElementById(id)};
var show=function(id){['ask','done','old'].forEach(function(one){at(one).hidden=one!==id})};
var t=/[#&]t=([A-Za-z0-9_-]{32,128})/.exec(location.hash);
history.replaceState(null,'',location.pathname);
if(!t){show('old');return}
at('form').addEventListener('submit',function(event){
event.preventDefault();
var word=at('one').value;
if(word!==at('two').value){at('wrong').textContent='The two are not the same.';return}
at('wrong').textContent='';at('save').disabled=true;
fetch('/auth/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t[1],newPassword:word})}).then(function(reply){
if(reply.ok){show('done');return}
if(reply.status===401){show('old');return}
at('save').disabled=false;
at('wrong').textContent=reply.status===429?'Too many tries. Please wait a while.':'That did not work. Please use 12 to 128 characters.';
}).catch(function(){at('save').disabled=false;at('wrong').textContent='No connection. Please try again.'});
});
})();
</script>`,
  );
