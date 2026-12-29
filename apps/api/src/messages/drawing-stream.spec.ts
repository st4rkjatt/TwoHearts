import type { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import type { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from './messages.gateway';

const stream = { streamId: 'tablet', protocol: 2 };
const line = { streamId: 'tablet', strokeIndex: 17 };
const point = { x: 0.12, y: 0.23 };
const batch = { ...line, points: [point], sequence: 1, offset: 1 };

function fixture() {
  const getMyCouple = jest.fn(async ({ id }: { id: string }) => ({
    id: id === 'stranger' ? 'other' : 'pair',
    memberCount: 2,
    status: 'connected',
  }));
  const gateway = new MessagesGateway(
    {} as JwtService,
    { getMyCouple } as unknown as CouplesService,
  );
  const clients: Socket[] = [];
  const emitPresence = jest.fn();
  const inRoom = jest.fn(async (room: string) =>
    clients.filter((client) => client.rooms.has(room)),
  );
  Object.defineProperty(gateway, 'server', {
    value: {
      in: (room: string) => ({ fetchSockets: () => inRoom(room) }),
      to: () => ({ emit: emitPresence }),
    },
  });
  const phone = (userId: string) => {
    const rooms = new Set<string>();
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    const client = {
      id: 'phone-' + clients.length,
      data: { userId },
      rooms,
      join: async (room: string) => void rooms.add(room),
      leave: async (room: string) => void rooms.delete(room),
      to,
    } as unknown as Socket;
    clients.push(client);
    return { client, to, emit, rooms };
  };
  return { gateway, phone, getMyCouple, emitPresence, inRoom };
}

describe('drawing session protocol', () => {
  it('passes a sticker on, and drops anything that is not an emoji', async () => {
    const { gateway, phone } = fixture();
    const a = phone('a');
    await gateway.joinDrawing(a.client, stream);
    const start = (emoji: string) =>
      gateway.startLiveStroke(a.client, {
        ...line,
        stroke: { color: '#C13E6B', width: 9, points: [point], emoji },
      });
    await expect(start('🌹')).resolves.toEqual({ ok: true });
    expect(a.emit).toHaveBeenLastCalledWith(
      'drawing:live:start',
      expect.objectContaining({ stroke: expect.objectContaining({ emoji: '🌹' }) }),
    );
    await start('read this');
    expect(a.emit.mock.calls.at(-1)![1].stroke).not.toHaveProperty('emoji');
  });

  it('negotiates incremental changes across every socket and preserves legacy joins', async () => {
    const { gateway, phone, emitPresence, inRoom } = fixture();
    const a = phone('a');
    const b = phone('b');
    const oldPhone = phone('b');
    await expect(gateway.joinDrawing(a.client, stream)).resolves.toMatchObject({ canPatch: true });
    expect(a.emit).toHaveBeenCalledWith('drawing:sync-request', {
      requesterUserId: 'a',
      requesterStreamId: 'tablet',
    });
    await expect(
      gateway.joinDrawing(b.client, { ...stream, streamId: 'phone' }),
    ).resolves.toMatchObject({
      ok: true,
      canPatch: true,
      activeUserIds: ['a', 'b'],
    });
    expect(emitPresence).toHaveBeenCalledTimes(2);
    const legacy = { streamId: 'legacy' };
    const joined = await gateway.joinDrawing(oldPhone.client, legacy);
    expect(joined).toEqual({ ok: true, partnerOnline: true, activeUserIds: ['a', 'b'] });
    expect(oldPhone.emit).toHaveBeenCalledWith('drawing:sync-request', { requesterUserId: 'b' });
    expect(emitPresence).toHaveBeenLastCalledWith('drawing:presence', {
      coupleId: 'pair',
      activeUserIds: ['a', 'b'],
    });
    await expect(
      gateway.removeLiveStroke(oldPhone.client, { ...legacy, strokeIndex: 0 }),
    ).resolves.toEqual({ ok: false });
    await gateway.leaveDrawing(oldPhone.client, legacy);
    expect(emitPresence).toHaveBeenLastCalledWith('drawing:presence', {
      coupleId: 'pair',
      activeUserIds: ['a', 'b'],
      canPatch: true,
    });
    inRoom.mockResolvedValueOnce([b.client]);
    const incomplete = await gateway.joinDrawing(a.client, stream);
    expect(incomplete).not.toHaveProperty('canPatch');
  });

  it('forwards 1,000 live batches in order without any per-batch couple or presence lookup', async () => {
    const { gateway, phone, getMyCouple, inRoom } = fixture();
    const a = phone('a');
    await gateway.joinDrawing(a.client, stream);
    getMyCouple.mockClear();
    inRoom.mockClear();
    a.emit.mockClear();
    await Promise.all([
      gateway.startLiveStroke(a.client, {
        ...line,
        stroke: { id: 's1', width: 3, color: '#B94F73', points: [point] },
      }),
      ...Array.from({ length: 1000 }, (_, i) =>
        gateway.appendLiveStroke(a.client, {
          ...batch,
          offset: i + 1,
          sequence: i + 1,
        }),
      ),
      gateway.endLiveStroke(a.client, { ...line, pointCount: 1001 }),
      gateway.removeLiveStroke(a.client, line),
      gateway.requestDrawingSync(a.client, line),
    ]);
    expect(a.emit).toHaveBeenCalledTimes(1004);
    expect(a.emit.mock.calls.slice(1, 1001).map(([, payload]) => payload.offset)).toEqual(
      Array.from({ length: 1000 }, (_, i) => i + 1),
    );
    expect(a.emit.mock.calls.slice(-3)).toEqual([
      ['drawing:live:end', { ...line, userId: 'a', pointCount: 1001 }],
      ['drawing:live:remove', { ...line, userId: 'a' }],
      [
        'drawing:sync-request',
        { requesterUserId: 'a', requesterStreamId: 'tablet', strokeIndex: 17 },
      ],
    ]);
    expect(getMyCouple).not.toHaveBeenCalled();
    expect(inRoom).not.toHaveBeenCalled();
  });

  it('rejects malformed offsets, counts, stream operations and excessive recovery requests', async () => {
    const { gateway, phone } = fixture();
    const a = phone('a');
    await expect(gateway.joinDrawing(a.client, { ...stream, protocol: '2' })).resolves.toEqual({
      ok: false,
    });
    await gateway.joinDrawing(a.client, stream);
    a.emit.mockClear();
    for (const bad of [-1, 1.5, null, '1', 100001, NaN]) {
      await expect(gateway.appendLiveStroke(a.client, { ...batch, offset: bad })).resolves.toEqual({
        ok: false,
      });
      await expect(gateway.endLiveStroke(a.client, { ...line, pointCount: bad })).resolves.toEqual({
        ok: false,
      });
      await expect(
        gateway.removeLiveStroke(a.client, { ...line, strokeIndex: bad }),
      ).resolves.toEqual({ ok: false });
      await expect(
        gateway.requestDrawingSync(a.client, { ...line, strokeIndex: bad }),
      ).resolves.toEqual({ ok: false });
    }
    await expect(gateway.appendLiveStroke(a.client, { ...batch, offset: 100000 })).resolves.toEqual(
      { ok: false },
    );
    await expect(gateway.endLiveStroke(a.client, { ...line, pointCount: 0 })).resolves.toEqual({
      ok: false,
    });
    expect(a.emit).not.toHaveBeenCalled();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(2000);
    try {
      for (let i = 0; i < 12; i++)
        await expect(gateway.requestDrawingSync(a.client, line)).resolves.toEqual({ ok: true });
      await expect(gateway.requestDrawingSync(a.client, line)).resolves.toEqual({ ok: false });
      clock.mockReturnValue(3000);
      await expect(gateway.requestDrawingSync(a.client, line)).resolves.toEqual({ ok: true });
    } finally {
      clock.mockRestore();
    }
  });

  it('binds the sender and couple at join, rejecting stale streams and queued events after eviction', async () => {
    const { gateway, phone } = fixture();
    const a = phone('a');
    const outsider = phone('stranger');
    const spoof = {
      ...line,
      userId: 'a',
      coupleId: 'pair',
      requesterUserId: 'a',
      requesterStreamId: 'forged',
    };
    await expect(gateway.requestDrawingSync(outsider.client, spoof)).resolves.toEqual({
      ok: false,
    });
    await gateway.joinDrawing(outsider.client, stream);
    await gateway.requestDrawingSync(outsider.client, spoof);
    expect(outsider.to).toHaveBeenLastCalledWith('couple:other:drawing');
    expect(outsider.emit).toHaveBeenLastCalledWith('drawing:sync-request', {
      requesterUserId: 'stranger',
      requesterStreamId: 'tablet',
      strokeIndex: 17,
    });
    await gateway.joinDrawing(a.client, stream);
    a.emit.mockClear();
    await expect(gateway.removeLiveStroke(a.client, { ...line, streamId: 'old' })).resolves.toEqual(
      { ok: false },
    );
    const queued = gateway.appendLiveStroke(a.client, batch);
    a.rooms.delete('couple:pair:drawing');
    await expect(queued).resolves.toEqual({ ok: false });
    await expect(gateway.removeLiveStroke(a.client, line)).resolves.toEqual({ ok: false });
    await expect(gateway.requestDrawingSync(a.client, line)).resolves.toEqual({ ok: false });
    expect(a.emit).not.toHaveBeenCalled();
  });
});
