import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Технический адрес Vercel — рабочий запасной адрес сайта. Редиректить с него на основной домен нельзя:
  // когда регистратор приостановил домен (clientHold, ноябрь 2026), редирект увёл всех посетителей на
  // неработающий адрес, и сайт не открывался совсем, хотя сам был исправен.
  // Чтобы поисковики не считали его дублем основного домена, отдаём для него noindex.
  async headers() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "oncarclik.vercel.app" }],
        headers: [{ key: "X-Robots-Tag", value: "noindex" }]
      }
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [{ source: "/", destination: "/index.html" }],
      afterFiles: [],
      fallback: []
    };
  }
};

export default nextConfig;
