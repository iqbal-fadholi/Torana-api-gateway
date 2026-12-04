import Redis from "ioredis";

export const CONFIG_UPDATED_CHANNEL = "gateway:config:updated";

const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";

export async function publishConfigUpdated(
  version: number,
  redisUrl: string = process.env.REDIS_URL ?? DEFAULT_REDIS_URL
): Promise<number> {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 2,
  });
  try {
    await client.connect();
    const subscribers = await client.publish(
      CONFIG_UPDATED_CHANNEL,
      JSON.stringify({ version })
    );
    return subscribers;
  } finally {
    client.disconnect();
  }
}
