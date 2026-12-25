import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';

function httpsPhotoUrl(picture?: string): string | undefined {
  if (!picture || picture.length > 2048) return undefined;
  try {
    const url = new URL(picture);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}

@Injectable()
export class FirebaseGoogleIdentity {
  private async auth() {
    const [{ getApps, initializeApp }, { getAuth }] = await Promise.all([
      import('firebase-admin/app'),
      import('firebase-admin/auth'),
    ]);
    const name = 'twohearts-google-auth';
    return getAuth(
      getApps().find((app) => app.name === name) ??
        initializeApp({ projectId: process.env.FIREBASE_AUTH_PROJECT_ID ?? 'two-sheart' }, name),
    );
  }

  /** Our side of a Google sign-in. The person's Google account itself is not touched. */
  async remove(uid: string): Promise<void> {
    try {
      await (await this.auth()).deleteUser(uid);
    } catch (error) {
      if ((error as { code?: string }).code === 'auth/user-not-found') return;
      throw new ServiceUnavailableException('The Google sign-in could not be removed. Try again.');
    }
  }

  async verify(
    idToken: string,
  ): Promise<{ uid: string; email: string; name?: string; photoUrl?: string }> {
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException('Google sign-in is temporarily unavailable.');
    }
    try {
      const identity = await (await this.auth()).verifyIdToken(idToken);
      if (
        !identity.email ||
        identity.email_verified !== true ||
        identity.firebase?.sign_in_provider !== 'google.com'
      ) {
        throw new UnauthorizedException('Choose a verified Google account.');
      }
      return {
        uid: identity.uid,
        email: identity.email,
        name: identity.name,
        photoUrl: httpsPhotoUrl(identity.picture),
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      if (
        ['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired'].includes(
          String(code),
        )
      ) {
        throw new UnauthorizedException('Google sign-in expired or was invalid. Try again.');
      }
      throw new ServiceUnavailableException('Google sign-in is temporarily unavailable.');
    }
  }
}
