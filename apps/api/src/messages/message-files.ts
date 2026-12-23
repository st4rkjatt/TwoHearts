import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

/** The voice notes, pictures and files of the messages. Who may read one is decided by its message. */
export const MESSAGE_FILES = Symbol('MESSAGE_FILES');

export interface MessageFiles {
  save(data: Buffer): Promise<string>;
  open(fileId: string): Readable | undefined;
  remove(fileIds: string[]): Promise<void>;
}

@Injectable()
export class InMemoryMessageFiles implements MessageFiles {
  private readonly files = new Map<string, Buffer>();
  async save(data: Buffer) {
    const id = randomUUID();
    this.files.set(id, data);
    return id;
  }
  open(fileId: string) {
    const data = this.files.get(fileId);
    return data && Readable.from([data]);
  }
  async remove(fileIds: string[]) {
    for (const id of fileIds) this.files.delete(id);
  }
}

@Injectable()
export class MongoMessageFiles implements MessageFiles {
  constructor(@InjectConnection('DATABASE_CONNECTION') private readonly connection: Connection) {}
  private get bucket() {
    return new mongo.GridFSBucket(this.connection.db!, { bucketName: 'messageFiles' });
  }
  async save(data: Buffer) {
    const upload = this.bucket.openUploadStream('file');
    await new Promise<void>((done, fail) => {
      upload.once('finish', done).once('error', fail);
      upload.end(data);
    });
    return upload.id.toString();
  }
  open(fileId: string) {
    return this.bucket.openDownloadStream(new mongo.ObjectId(fileId));
  }
  async remove(fileIds: string[]) {
    for (const id of fileIds) {
      try {
        await this.bucket.delete(new mongo.ObjectId(id));
      } catch {
        // Gone already.
      }
    }
  }
}
