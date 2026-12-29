/**
 * Makes an account for the admin pages: the only way to add somebody to the team or to give a role. It
 * writes straight to the database, so it works only for who has the server's own keys.
 *
 *   npm run build && npm run admin:make -- <email> <role> "<name>"
 *
 * It takes MONGO_URI and ADMIN_SECRET (the same ones the server has) from the environment, or asks for
 * them. For somebody who is in the team already it makes a new password and a new authenticator key.
 */
import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import { isEmail } from 'class-validator';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import qrcode from 'qrcode-generator';

import { ADMIN_ROLES, type AdminRole } from './admin-roles';

const USAGE = `Usage: npm run admin:make -- <email> <${ADMIN_ROLES.join('|')}> "<name>"`;

/** Typed in without being shown. */
async function secret(name: string): Promise<string> {
  const given = process.env[name]?.trim();
  if (given) return given;
  if (!process.stdin.isTTY) throw new Error(`${name} is missing`);
  process.stderr.write(`${name} of the server (it is not shown): `);
  const silent = new Writable({ write: (_text, _encoding, done) => done() });
  const line = createInterface({ input: process.stdin, output: silent, terminal: true });
  const answer = await line.question('');
  line.close();
  process.stderr.write('\n');
  return answer.trim();
}

/** Two rows in each line, black on white whatever the colours of the terminal are. */
function drawn(text: string): string {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  const edge = 3;
  const dark = (y: number, x: number) =>
    y >= 0 && x >= 0 && y < size && x < size && code.isDark(y, x);
  let lines = '';
  for (let y = -edge; y < size + edge; y += 2) {
    let line = '';
    for (let x = -edge; x < size + edge; x++) {
      const [top, bottom] = [dark(y, x), dark(y + 1, x)];
      line += top ? (bottom ? '█' : '▀') : bottom ? '▄' : ' ';
    }
    lines += `\x1b[38;2;0;0;0;48;2;255;255;255m${line}\x1b[0m\n`;
  }
  return lines;
}

/** So that a wrong scan, or a look at an older entry, shows here and not as a refused sign-in. */
async function tryCode(isRight: (code: string) => Promise<boolean>): Promise<void> {
  const line = createInterface({ input: process.stdin, output: process.stdout });
  for (;;) {
    const typed = await line.question('\nThe 6 digits the new entry shows now (Enter to skip): ');
    const code = typed.replace(/\s/g, '');
    if (!code) break;
    if (await isRight(code)) {
      console.log('Right. Sign in with the password above and the next code.');
      break;
    }
    console.log(
      'Wrong. Remove every "Feelmii Admin" entry in the app and scan the code above again.',
    );
  }
  line.close();
}

async function run(): Promise<void> {
  const [givenEmail = '', role = '', givenName = ''] = process.argv.slice(2);
  const email = givenEmail.trim().toLowerCase();
  const name = givenName.trim();
  const isRole = (ADMIN_ROLES as readonly string[]).includes(role);
  if (!isEmail(email) || !isRole || !name || name.length > 80) throw new Error(USAGE);
  process.env.MONGO_URI = await secret('MONGO_URI');
  process.env.ADMIN_SECRET = await secret('ADMIN_SECRET');

  // Only now: these choose at loading whether there is a database.
  const [{ DatabaseModule }, { AdminTeamModule }, { AdminAuthService, ADMIN_SECRET_MIN }] =
    await Promise.all([
      import('../database/database.module'),
      import('./admin.module'),
      import('./admin-auth.service'),
    ]);
  if (process.env.ADMIN_SECRET.length < ADMIN_SECRET_MIN) {
    throw new Error(`ADMIN_SECRET has to have ${ADMIN_SECRET_MIN} characters or more`);
  }
  class MakeAdminModule {}
  const app = await NestFactory.createApplicationContext(
    { module: MakeAdminModule, imports: [DatabaseModule.register(), AdminTeamModule] },
    { logger: ['error'], abortOnError: false },
  );
  try {
    const made = await app.get(AdminAuthService).makeAccount(email, name, role as AdminRole);
    // Without the name and password that stand before the @.
    const database = process.env.MONGO_URI.replace(/^\w+(\+srv)?:\/\/(.*@)?|\?.*$/g, '');
    console.log(`
Made in the database ${database}

  Email     ${email}
  Password  ${made.password}
  Role      ${role}

Scan this with Google Authenticator. It shows up as "Feelmii Admin: ${made.entry}":

${drawn(made.codeUrl)}
Or type this key into it: ${made.codeKey.match(/.{4}/g)!.join(' ')}

This is shown only once. Keep the password in a password manager and give it to nobody else.
An older password and authenticator entry for this email do not work any more: remove that entry.`);
    if (process.stdin.isTTY)
      await tryCode((code) => app.get(AdminAuthService).isCodeOf(email, code));
  } finally {
    await app.close();
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
