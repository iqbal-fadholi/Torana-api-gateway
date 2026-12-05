import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Custom API Gateway — Control Plane",
  description: "API Gateway Policy Designer, Registry, Monetization & Analytics",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
