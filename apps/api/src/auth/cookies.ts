import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import * as z from "zod";

/**
 * A signed cookie that holds a value until it expires. The value names its cookie, because the signature alone doesn't
 * stop someone from sending the content of one cookie as another.
 */
export function signedCookie<T extends z.ZodType>(
  name: string,
  value: T,
  { secret, secure, seconds }: { secret: string; secure: boolean; seconds: number },
) {
  const fullName = secure ? `__Host-${name}` : name;
  const options = { path: "/", httpOnly: true, sameSite: "Lax", secure } as const;
  const content = z.object({ cookie: z.literal(name), expires: z.number(), value });

  return {
    async read(c: Context): Promise<z.infer<T> | undefined> {
      const raw = await getSignedCookie(c, secret, fullName);
      if (!raw) return undefined;
      try {
        const parsed = content.parse(JSON.parse(Buffer.from(raw, "base64url").toString())) as {
          expires: number;
          value: z.infer<T>;
        };
        return parsed.expires > Date.now() ? parsed.value : undefined;
      } catch {
        return undefined;
      }
    },
    write(c: Context, next: z.infer<T>) {
      const raw = JSON.stringify({ cookie: name, expires: Date.now() + seconds * 1000, value: next });
      return setSignedCookie(c, fullName, Buffer.from(raw).toString("base64url"), secret, {
        ...options,
        maxAge: seconds,
      });
    },
    clear(c: Context) {
      deleteCookie(c, fullName, options);
    },
  };
}
