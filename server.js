import express from "express";
import dns from "node:dns/promises";
import net from "node:net";
import { Agent } from "undici";

const app = express();
const port = process.env.PORT || 3000;

app.disable("x-powered-by");
app.use(express.static("public"));

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b, c, d] = address.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a === 0 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a >= 224 && b <= 239) ||
      d === 0
    );
  }

  const normalized = address.toLowerCase();
  return (
    normalized === "::1" ||
    normalized === "::" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe8") ||
    normalized.startsWith("fe9") ||
    normalized.startsWith("fea") ||
    normalized.startsWith("feb")
  );
}

async function validateUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("有効なURLを入力してください");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("httpまたはhttpsのURLのみ使用できます");
  }

  const hostname = url.hostname;
  let addresses;
  if (net.isIP(hostname)) {
    addresses = [hostname];
  } else {
    addresses = (await dns.lookup(hostname, { all: true })).map(
      (result) => result.address
    );
  }

  if (!addresses.length || addresses.some(isPrivateAddress)) {
    throw new Error("内部ネットワークのURLは使用できません");
  }

  return { url, address: addresses[0] };
}

function proxyUrl(originalUrl) {
  return `/proxy?url=${encodeURIComponent(originalUrl)}`;
}

function rewriteHtml(html, baseUrl) {
  return html
    .replace(/<(base)\b[^>]*>/gi, "")
    .replace(
      /\b(href|src|poster|action|formaction|data)\s*=\s*(?:(["'])(.*?)\2|([^\s>]+))/gi,
      (match, attribute, quote, quotedValue, unquotedValue) => {
        const value = quotedValue || unquotedValue;
        if (
          !value ||
          value.startsWith("#") ||
          value.startsWith("data:") ||
          value.startsWith("javascript:")
        ) {
          return match;
        }

        try {
          const absolute = new URL(value, baseUrl).href;
          if (absolute.startsWith("javascript:") || absolute.startsWith("mailto:")) {
            return match;
          }
          return `${attribute}=${quote || '"'}${proxyUrl(absolute)}${quote || '"'}`;
        } catch {
          return match;
        }
      }
    )
    .replace(/srcset\s*=\s*(["'])(.*?)\1/gi, (match, quote, value) => {
      const rewritten = value
        .split(",")
        .map((entry) => {
          const [source, descriptor] = entry.trim().split(/\s+/, 2);
          try {
            const absolute = new URL(source, baseUrl).href;
            return `${proxyUrl(absolute)}${descriptor ? ` ${descriptor}` : ""}`;
          } catch {
            return entry;
          }
        })
        .join(", ");
      return `srcset=${quote}${rewritten}${quote}`;
    });
}

app.get("/proxy", async (request, response) => {
  const rawUrl = request.query.url;
  if (typeof rawUrl !== "string") {
    return response.status(400).send("urlパラメータが必要です");
  }

  try {
    const target = await validateUrl(rawUrl);
    const url = target.url;
    const dispatcher = new Agent({
      connect: {
        lookup(hostname, options, callback) {
          const family = net.isIPv6(target.address) ? 6 : 4;
          callback(null, target.address, family);
        }
      }
    });
    const upstream = await fetch(url, {
      redirect: "manual",
      dispatcher,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      },
      signal: AbortSignal.timeout(15000)
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      if (!location) {
        return response.status(upstream.status).end();
      }
      const redirected = await validateUrl(new URL(location, url).href);
      return response.redirect(`/proxy?url=${encodeURIComponent(redirected.href)}`);
    }

    if (!upstream.ok) {
      return response
        .status(upstream.status)
        .send(`対象サイトのエラー: HTTP ${upstream.status}`);
    }

    const contentType = upstream.headers.get("content-type") || "application/octet-stream";
    response.setHeader("Content-Type", contentType);

    if (contentType.includes("text/html")) {
      const html = await upstream.text();
      return response.send(rewriteHtml(html, upstream.url || url.href));
    }

    const body = Buffer.from(await upstream.arrayBuffer());
    return response.send(body);
  } catch (error) {
    const status = error.name === "TimeoutError" ? 504 : 400;
    return response.status(status).send(error.message || "サイトを取得できませんでした");
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Web proxy running at http://localhost:${port}`);
});
