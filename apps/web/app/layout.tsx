import type { Metadata, Viewport } from "next";
import { colors } from "@myai/design-tokens";
import "./globals.css";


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
    <html lang="en">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
