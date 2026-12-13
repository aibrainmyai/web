import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { colors } from "@myai/design-tokens";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "MyAI", template: "%s · MyAI" },
  description:
    "MyAI: your personal AI assistant in English, Bahasa Melayu, Chinese and Tamil. Proudly Malaysian.",
};

export const viewport: Viewport = {
  themeColor: colors.bg,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
