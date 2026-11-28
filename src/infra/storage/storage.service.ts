import { Injectable, Logger } from '@nestjs/common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { env } from '../../config/env.config';
import { IdGenerator } from '../../common/id.generator';

export interface UploadResult {
  id: string;
  name: string;
  url: string;
  size: number;
  mimeType: string;
}

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly localUploadDir: string;

  constructor(private readonly idGen: IdGenerator) {
    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    const preferredDir = isServerless
      ? path.join(os.tmpdir(), 'uploads')
      : path.resolve(process.cwd(), 'uploads');

    this.localUploadDir = this.ensureUploadDir(preferredDir);
  }

  private ensureUploadDir(targetDir: string): string {
    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      return targetDir;
    } catch (err: any) {
      const fallbackDir = path.join(os.tmpdir(), 'uploads');
      this.logger.warn(
        `Cannot initialize upload directory at ${targetDir} (${err.code || err.message}); falling back to ${fallbackDir}`,
      );
      try {
        if (!fs.existsSync(fallbackDir)) {
          fs.mkdirSync(fallbackDir, { recursive: true });
        }
      } catch (fallbackErr: any) {
        this.logger.error(`Failed to initialize fallback upload dir ${fallbackDir}: ${fallbackErr.message}`);
      }
      return fallbackDir;
    }
  }

  async upload(
    buffer: Buffer,
    originalName: string,
    mimeType: string,
    purpose: string,
  ): Promise<UploadResult> {
    const fileId = this.idGen.generate('fil');
    const ext = path.extname(originalName) || '';
    const storedFileName = `${fileId}${ext}`;
    const filePath = path.join(this.localUploadDir, storedFileName);

    await fs.promises.writeFile(filePath, buffer);

    const publicUrl = `/api/v1/files/${fileId}/download`;

    return {
      id: fileId,
      name: originalName,
      url: publicUrl,
      size: buffer.length,
      mimeType,
    };
  }

  async getSignedUrl(fileId: string): Promise<string> {
    return `/api/v1/files/${fileId}/download`;
  }
}

