import type { JwtService } from '@nestjs/jwt';
import type { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from './messages.gateway';

const couple = { id: 'c1', status: 'connected', memberCount: 2, partner: { id: 'aman' } };

/** A socket whose couple lookups take the given number of milliseconds, in order. */
function build(delays: number[]) {
  const lookups = [...delays];
  const couples = {
    getMyCouple: jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, lookups.shift() ?? 0));
      return couple;
    }),
  } as unknown as CouplesService;
  const gateway = new MessagesGateway({} as JwtService, couples);
  const rooms = new Set<string>();
  const client = {
    data: { userId: 'priya' } as Record<string, unknown>,
    rooms,
    join: jest.fn(async (room: string) => void rooms.add(room)),
    leave: jest.fn(async (room: string) => void rooms.delete(room)),
    to: () => ({ emit: jest.fn() }),
  };
  const call = {
    join: (streamId: string) => gateway.joinDrawing(client as never, { streamId }),
    leave: (streamId?: string) =>
      gateway.leaveDrawing(client as never, streamId ? { streamId } : undefined),
  };
  return { client, rooms, call };
}

describe('drawing on a socket shared by every screen', () => {
  it('stays in a drawing reopened right after closing, even when the leave is slow', async () => {
    const { client, rooms, call } = build([0, 40, 0]);
    await call.join('first');
    await Promise.all([call.leave('first'), call.join('second')]);
    expect(client.data.activeDrawingStreamId).toBe('second');
    expect(rooms.has('couple:c1:drawing')).toBe(true);
  });

  it('ignores a late goodbye from a drawing that was already closed', async () => {
    const { client, rooms, call } = build([]);
    await call.join('first');
    await call.leave('first');
    await call.join('second');
    await expect(call.leave('first')).resolves.toEqual({ ok: true });
    expect(client.data.activeDrawingStreamId).toBe('second');
    expect(rooms.has('couple:c1:drawing')).toBe(true);
  });

  it('still leaves for older apps that send no stream', async () => {
    const { client, rooms, call } = build([]);
    await call.join('first');
    await call.leave();
    expect(client.data.activeDrawingStreamId).toBeUndefined();
    expect(rooms.has('couple:c1:drawing')).toBe(false);
  });

  it('keeps working after one step fails', async () => {
    const { client, call } = build([]);
    client.join.mockRejectedValueOnce(new Error('adapter down'));
    await expect(call.join('first')).rejects.toThrow('adapter down');
    await expect(call.join('second')).resolves.toMatchObject({ ok: true });
  });
});
