import type { Metadata } from "next";
import { Source_Sans_3 } from "next/font/google";
import { AppFrame } from "@/components/app-frame";
import "./globals.css";

const sans = Source_Sans_3({
  subsets: ["latin"],
  variable: "--font-sans",
});

export const metadata: Metadata = {
  title: "Genesis",
  description: "Stock image batches: theme, generation, culling, and keywording.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} dark h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        <AppFrame>{children}</AppFrame>
      </body>
    </html>
  );
}
