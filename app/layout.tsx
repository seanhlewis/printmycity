import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "printmycity — turn any city into a 3D print",
  description:
    "Draw any area of a city, pull its buildings from OpenStreetMap, synthesize a 3D model, and tile it for your 3D printer — all in your browser.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
