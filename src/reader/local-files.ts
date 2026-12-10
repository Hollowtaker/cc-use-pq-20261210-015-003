import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export async function loadFile(path: string, maximum: number) {
  const before = await lstat(path);
  if (!before.isFile() || before.size>maximum) {
    throw new RangeError('导览文件不是预算内的普通文件');
  }
  const f = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await f.stat();
    if (!current.isFile() || current.dev!==before.dev || current.ino!==before.ino || current.size!==before.size) {
      throw new RangeError('文件在开始读取前已发生变化');
    }
    const result = Buffer.alloc(current.size);
    let at = 0;
    while (at<result.length) {
      const {bytesRead} = await f.read(result,at,result.length-at,at);
      if (!bytesRead) {
        throw new RangeError('来件在读取途中截断');
      }
      at += bytesRead;
    }
    const final = await f.stat();
    if (final.mtimeMs!==current.mtimeMs || final.size!==current.size) {
      throw new RangeError('归档文件在读取过程中更新');
    }
    return result;
  } finally {
    await f.close();
  }
}

export async function loadJSON(path: string) {
  const bytes = await loadFile(path,320_000);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

export async function storeFile(path: string, contents: Buffer) {
  const dir = await realpath(dirname(resolve(path)));
  const partial = join(dir,'.guide-'+randomBytes(10).toString('hex'));
  const f = await open(partial,'wx',0o600);
  try {
    try {
      await f.writeFile(contents);
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(partial,join(dir,basename(path)));
  } finally {
    try {
      await unlink(partial);
    } catch(error) {
      if ((error as NodeJS.ErrnoException).code!=='ENOENT') {
        throw error;
      }
    }
  }
}
