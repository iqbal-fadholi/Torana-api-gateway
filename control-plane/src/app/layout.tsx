import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Custom API Gateway — Control Plane",
  description: "Policy Compiler, API Registry, and Analytics Control Plane",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
