import { deleteAccountPage, privacyPage } from './legal-pages';

describe('the pages the Play Store links to', () => {
  it('promise the same dates as the app', () => {
    for (const page of [privacyPage(), deleteAccountPage()]) {
      expect(page).toContain('24 hours');
      expect(page).toContain('7 days');
      expect(page).toContain('Delete account');
      expect(page).toContain('triptrace.st4rk@gmail.com');
      expect(page).not.toMatch(/\*\*|\n- |## |\[[a-z ]+\]/i);
    }
  });
});
