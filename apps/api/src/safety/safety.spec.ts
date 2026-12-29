import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryMessagesRepository } from '../messages/messages.repository';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryBlocksRepository } from './blocks.repository';
import { InMemoryReportsRepository } from './reports.repository';
import { SafetyService } from './safety.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

async function build() {
  process.env.PAIRING_CODE_SECRET = 'synthetic-pairing-secret-of-32-chars';
  const users = new UsersService(new InMemoryUsersRepository());
  const blocks = new InMemoryBlocksRepository();
  const closeCouple = jest.fn();
  const gateway = {
    isUserOnline: () => true,
    broadcastPartnerConnected: jest.fn(),
    closeCouple,
    broadcastInviteUpdated: jest.fn(),
    broadcastInviteRequest: jest.fn(),
  };
  const couples = new CouplesService(
    users,
    new InMemoryCouplesRepository(),
    undefined,
    gateway as never,
    undefined,
    blocks,
  );
  const messages = new InMemoryMessagesRepository();
  const reports = new InMemoryReportsRepository();
  const safety = new SafetyService(
    blocks,
    reports,
    messages,
    couples,
    users,
    new AuthRateLimiter(),
  );
  const person = async (displayName: string) =>
    auth((await users.create({ email: `${displayName}@example.test`, displayName, city: '' })).id);
  const [priya, aarav, stranger] = [
    await person('Priya'),
    await person('Aarav'),
    await person('Stranger'),
  ];
  const pair = async () => {
    const { inviteCode: code } = await couples.createInvite(priya);
    await couples.requestInvite(aarav, { code });
    return couples.approveInvite(priya, aarav.id);
  };
  return { couples, blocks, messages, safety, priya, aarav, stranger, pair, closeCouple, gateway };
}

describe('blocking', () => {
  it('disconnects at once, keeps the two apart, and can be taken back', async () => {
    const t = await build();
    const couple = await t.pair();
    expect(await t.safety.block(t.priya, t.aarav.id)).toEqual({
      blocked: true,
      disconnected: true,
    });
    expect(t.closeCouple).toHaveBeenCalledWith(couple.id, expect.arrayContaining([t.aarav.id]));
    // Without a couple nothing goes through: messages, drawings, gifts and sockets all ask for it.
    expect(await t.couples.getMyCouple(t.aarav)).toBeNull();
    for (const [owner, joiner] of [
      [t.priya, t.aarav],
      [t.aarav, t.priya],
    ] as const) {
      const { inviteCode: code } = await t.couples.createInvite(owner);
      await expect(t.couples.requestInvite(joiner, { code })).rejects.toThrow();
    }
    expect((await t.safety.blocked(t.priya)).people).toMatchObject([{ displayName: 'Aarav' }]);
    // The other one is not told, and cannot see it either.
    expect((await t.safety.blocked(t.aarav)).people).toEqual([]);

    await t.safety.unblock(t.priya, t.aarav.id);
    await expect(t.pair()).resolves.toMatchObject({ status: 'connected' });
  });

  it('declines a request that waits, and one’s own to them', async () => {
    const t = await build();
    const { inviteCode: code } = await t.couples.createInvite(t.priya);
    await t.couples.requestInvite(t.aarav, { code });
    expect(await t.safety.block(t.priya, t.aarav.id)).toEqual({
      blocked: true,
      disconnected: false,
    });
    expect((await t.couples.getInviteState(t.aarav)).outgoingRequest).toBeNull();
    await expect(t.couples.approveInvite(t.priya, t.aarav.id)).rejects.toThrow();

    const second = await build();
    const invite = await second.couples.createInvite(second.priya);
    await second.couples.requestInvite(second.aarav, { code: invite.inviteCode });
    await second.safety.block(second.aarav, second.priya.id);
    expect((await second.couples.getInviteState(second.aarav)).outgoingRequest).toBeNull();
    await expect(second.couples.approveInvite(second.priya, second.aarav.id)).rejects.toThrow();
  });

  it('works only between people who met here, and never tells who exists', async () => {
    const t = await build();
    await t.pair();
    const words = (id: string) =>
      t.safety.block(t.priya, id).catch((error: Error) => error.message);
    expect(await words(t.stranger.id)).toBe('This person is not available');
    expect(await words('nobody')).toBe('This person is not available');
    expect(await words(t.priya.id)).toBe('This person is not available');
  });
});

describe('reporting', () => {
  const report = { clientReportId: 'synthetic-report-0001', category: 'harassment' as const };

  it('keeps only what was chosen, marks words the server cannot check, and arrives once', async () => {
    const t = await build();
    const couple = await t.pair();
    const write = (content: string, more: object = {}) =>
      t.messages.create({
        coupleId: couple.id,
        senderUserId: t.aarav.id,
        clientMessageId: `synthetic-${content.length}-0000000000`,
        kind: 'chat',
        content,
        ...more,
      } as never);
    const open = await write('plain words');
    const sealed = await write('Update the app to read', { sealed: 'closed' });
    await write('something private nobody chose');
    const send = () =>
      t.safety.report(t.priya, {
        ...report,
        userId: t.aarav.id,
        messages: [
          { id: open.id, text: 'words the reporter made up' },
          { id: sealed.id, text: 'what the phone could read' },
          { id: 'not-in-this-couple', text: 'x' },
        ],
      });
    expect((await send()).reportId).toBe((await send()).reportId);
    const { items: queue } = await t.safety.reviewQueue({ status: 'open' });
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      reporterName: 'Priya',
      reportedName: 'Aarav',
      messageCount: 2,
    });
    // The list says how many there are; the words come only with one report.
    expect(JSON.stringify(queue)).not.toContain('plain words');
    const opened = await t.safety.reviewOne(queue[0]!.id);
    expect(opened.messages).toMatchObject([
      { text: 'plain words', confirmed: true },
      { text: 'what the phone could read', confirmed: false },
    ]);
    expect(JSON.stringify(opened)).not.toContain('nobody chose');
    // Reporting is not blocking.
    expect((await t.couples.getMyCouple(t.priya))?.status).toBe('connected');
  });

  it('attaches nothing by itself, works after a disconnect, and keeps the history of the review', async () => {
    const t = await build();
    await t.pair();
    await t.safety.block(t.priya, t.aarav.id);
    const { reportId } = await t.safety.report(t.priya, { ...report, userId: t.aarav.id });
    expect((await t.safety.reviewOne(reportId)).messages).toEqual([]);
    await t.safety.reviewStep(reportId, 'reviewing');
    await t.safety.reviewStep(reportId, 'resolved', 'account switched off');
    const done = await t.safety.reviewOne(reportId);
    expect(done.status).toBe('resolved');
    expect(done.history.map(({ status }) => status)).toEqual(['open', 'reviewing', 'resolved']);
    expect((await t.safety.reviewQueue({ status: 'open' })).items).toEqual([]);
    await expect(t.safety.reviewStep('nothing', 'resolved')).rejects.toThrow('not found');
  });

  it('puts a child or a threat before everything that waited longer', async () => {
    const t = await build();
    await t.pair();
    const about = { userId: t.aarav.id };
    for (const [i, category] of (['spam', 'other', 'threat', 'minor'] as const).entries()) {
      await t.safety.report(t.priya, {
        ...about,
        category,
        clientReportId: `synthetic-order-0000${i}`,
      });
    }
    const kinds = async (query: object = {}) =>
      (await t.safety.reviewQueue({ status: 'open', ...query })).items.map((one) => one.category);
    expect(await kinds()).toEqual(['threat', 'minor', 'spam', 'other']);
    expect(await kinds({ category: 'spam' })).toEqual(['spam']);
    expect(await kinds({ text: 'aarav@' })).toHaveLength(4);
    expect(await kinds({ text: 'PRIYA' })).toHaveLength(4);
    expect(await kinds({ text: 'stranger' })).toEqual([]);
    expect(await t.safety.waiting()).toEqual({ open: 4, reviewing: 0, urgent: 2 });
    expect(await t.safety.countAbout(t.aarav.id)).toBe(4);
  });
});
