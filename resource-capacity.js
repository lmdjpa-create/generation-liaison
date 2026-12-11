const { readFile } = require('node:fs/promises');

const cgroupLayouts = [
  {
    name: 'cgroup-v2',
    current: '/sys/fs/cgroup/memory.current',
    limit: '/sys/fs/cgroup/memory.max'
  },
  {
    name: 'cgroup-v1',
    current: '/sys/fs/cgroup/memory/memory.usage_in_bytes',
    limit: '/sys/fs/cgroup/memory/memory.limit_in_bytes'
  }
];

async function readOptionalFile(filePath, readFileImpl) {
  try {
    return (await readFileImpl(filePath, 'utf8')).trim();
  } catch (error) {
    if (['EACCES', 'ENOENT', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
}

async function readContainerMemory(readFileImpl = readFile) {
  for (const layout of cgroupLayouts) {
    const [currentValue, limitValue] = await Promise.all([
      readOptionalFile(layout.current, readFileImpl),
      readOptionalFile(layout.limit, readFileImpl)
    ]);
    if (!/^\d+$/.test(currentValue || '') || !limitValue) continue;

    const used = BigInt(currentValue);
    const parsedLimit = /^\d+$/.test(limitValue) ? BigInt(limitValue) : null;
    const limit = limitValue === 'max' || parsedLimit === null || parsedLimit >= (1n << 60n)
      ? null
      : parsedLimit;

    return {
      source: layout.name,
      usedBytes: String(used),
      limitBytes: limit === null ? null : String(limit),
      availableBytes: limit === null ? null : String(limit > used ? limit - used : 0n)
    };
  }

  return { source: null, usedBytes: null, limitBytes: null, availableBytes: null };
}

function databaseCapacity(usedValue, configuredLimit = process.env.DATABASE_STORAGE_LIMIT_BYTES) {
  if (typeof usedValue !== 'string' || !/^\d+$/.test(usedValue)) {
    throw new Error('PostgreSQL returned an invalid database size.');
  }
  if (configuredLimit === undefined) {
    return { usedBytes: usedValue, limitBytes: null, availableBytes: null };
  }
  if (typeof configuredLimit !== 'string' || !/^[1-9]\d*$/.test(configuredLimit)) {
    throw new Error('DATABASE_STORAGE_LIMIT_BYTES must be a positive integer number of bytes.');
  }

  const used = BigInt(usedValue);
  const limit = BigInt(configuredLimit);
  return {
    usedBytes: String(used),
    limitBytes: String(limit),
    availableBytes: String(limit > used ? limit - used : 0n)
  };
}

module.exports = { databaseCapacity, readContainerMemory };
