import {
  DEACTIVATE_WITHIN_HOURS,
  DELETE_WITHIN_DAYS,
} from '../account-deletion/account-deletion.service';

/** STILL TO FILL IN before this goes live: who runs Feelmii, and where people can write. */
export const OPERATOR = '[name of the person or company behind Feelmii]';
export const CONTACT_EMAIL = '[contact email]';
const UPDATED = '25 December 2026';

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
.note{background:#fff;border-radius:16px;padding:1rem 1.25rem;margin:1.5rem 0}
.date{margin:0;color:#7A4763}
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

export const privacyPage = () =>
  page(
    'Privacy policy',
    `<p class="date">Last updated: ${UPDATED}</p>
<p>Feelmii is a private app for two people in a relationship. This page says what we keep about you, why, who can see it, and how you can have it deleted. Feelmii is run by ${OPERATOR} ("we").</p>
<div class="note"><strong>In short</strong>
<ul>
<li>We use your data only to make the app work for the two of you.</li>
<li>We show no ads, and we do not sell your data.</li>
<li>Once both of you have the current app, new chat messages are locked: only the two of you can open them.</li>
<li>You can ask us to delete your account at any time, in the app.</li>
</ul></div>

<h2>What we keep</h2>
<ul>
<li><strong>Account:</strong> your email and your name. If you sign up with a password, we keep a scrambled form of it, never the password itself. If you sign in with Google, we receive your name, your email, an account number and the link to your Google photo.</li>
<li><strong>Profile, if you fill it in:</strong> age, sex, city, the date your relationship started, and the character and room you choose.</li>
<li><strong>Your partner:</strong> which account yours is connected to, and since when.</li>
<li><strong>Feelings:</strong> the moods and feelings you share, your mood of each day, hugs, gifts and other moments.</li>
<li><strong>Chat:</strong> messages, love notes, photos, voice notes, files, reactions, and when a message was sent and seen.</li>
<li><strong>Drawings</strong> you send, and whether they arrived and were opened.</li>
<li><strong>When you are there:</strong> whether you are online and when you were last seen.</li>
<li><strong>Phone:</strong> an address for sending notifications to your phone and your choices about them.</li>
<li><strong>Technical records:</strong> our servers note each request (time, address asked for, result), and our hosting provider also records your IP address. We use this to find faults and stop misuse.</li>
</ul>
<p>We do not collect your location, your contacts or your phone number, and there is no advertising or tracking software in the app.</p>

<h2>What is locked in chat, and what is not</h2>
<p>Once both of you have a version of the app that supports it, new messages are end-to-end encrypted: they are locked on the phone that sends them and opened only on your partner's phone. This covers the words, photos, voice notes and files. We cannot read them.</p>
<ul>
<li>We can still see who wrote, when, roughly how large it was, emoji reactions and whether it was seen.</li>
<li>Moods, gifts, drawings and your profile are not locked in this way. They are protected on the way between your phone and our servers.</li>
<li>Messages from before both phones supported this are stored on our servers without that lock.</li>
<li>There is no backup of your key. On a new phone, or after removing the app, old locked messages cannot be opened, and we cannot bring them back.</li>
</ul>

<h2>What we use it for</h2>
<ul>
<li>to sign you in and connect you with your partner</li>
<li>to show your partner what you share, and send you notifications about it</li>
<li>to keep the app safe, find faults and answer you when you write to us</li>
</ul>
<p>We use it for nothing else: no advertising, no profiles about you, no training of AI models.</p>

<h2>Who can see it</h2>
<ul>
<li><strong>Your partner</strong> sees what you share in the app: your name, photo, character, moods, messages, drawings and gifts, and when you are online or were last seen.</li>
<li><strong>Companies that run things for us:</strong> Google (Google sign-in, Firebase notifications and Google Cloud servers) and the provider of our MongoDB database. They handle the data for us and may keep it in other countries than yours.</li>
<li><strong>Authorities</strong>, only where the law obliges us.</li>
</ul>
<p>We do not sell or rent your data to anyone.</p>

<h2>What the app may ask your phone for</h2>
<ul>
<li><strong>Notifications:</strong> to tell you when your partner sends something.</li>
<li><strong>Microphone:</strong> only while you record a voice note.</li>
<li><strong>Photos and files:</strong> only the ones you pick to send or save.</li>
</ul>
<p>You can say no to each of them, or change it later in your phone's settings.</p>

<h2>How long we keep it</h2>
<ul>
<li>We keep your data as long as you have an account.</li>
<li>A message you delete for both is erased from our servers; a small mark stays that something was there. "Clear chat for both" removes the messages.</li>
<li>When you end the connection with your partner, your daily moods and shared room state are removed. Messages and drawings stay on our servers until you clear them or delete your account.</li>
</ul>

<h2 id="delete">Deleting your account</h2>
<p>In the app, open <strong>Profile</strong>, then <strong>Delete account</strong>, and send the request. Without the app, write to ${CONTACT_EMAIL} from the email address of your account.</p>
<ul>
<li>Within <strong>${DEACTIVATE_WITHIN_HOURS} hours</strong> of your request your account is switched off.</li>
<li>Within <strong>${DELETE_WITHIN_DAYS} days</strong> of your request it is deleted for good.</li>
</ul>
<p>We then delete:</p>
${DELETED}
<p>What your partner sent belongs to their account and stays with them. We keep a short record that you asked and that it was done. Technical records run out on their own.</p>

<h2>Your rights</h2>
<p>You can ask us what we keep about you, ask for a copy, have something corrected or deleted, or take back a permission you gave. Much of this you can do in the app under Profile. For the rest, write to us. You may also complain to the data protection authority where you live.</p>

<h2>Age</h2>
<p>Feelmii is for adults. You must be 18 or older. If we learn that someone younger has an account, we delete it.</p>

<h2>Safety</h2>
<p>Data travels to our servers over an encrypted connection, passwords are stored only in scrambled form, and your secret chat key stays on your phone. No system is perfectly safe. If something happens that puts your data at risk, we tell you and the authorities as the law requires.</p>

<h2>Changes</h2>
<p>If we change this policy, we change the date at the top. If the change matters to you, we also tell you in the app before it applies.</p>

<h2>Contact</h2>
<p>${OPERATOR}<br>${CONTACT_EMAIL}</p>`,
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
