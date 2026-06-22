/** @type {import('next').NextConfig} */
const nextConfig = {
  // Fully static — no server. `next build` emits a static site to ./out.
  output: "export",
  reactStrictMode: false,
  transpilePackages: ["three"],
  images: { unoptimized: true },
};

module.exports = nextConfig;
