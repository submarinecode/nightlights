import type { Metadata } from "next";
import { IBM_Plex_Mono, Instrument_Sans, Instrument_Serif } from "next/font/google";
import "./globals.css";

const sans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
});

const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-serif",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

const description =
  "NightEye tracks nighttime lights for every country. Seasonal composites of NASA VIIRS day/night band imagery, from 2012 onward, with state and province outlines.";

export const metadata: Metadata = {
  metadataBase: new URL("https://nighteye.matthewlizak.pl"),
  title: {
    default: "NightEye",
    template: "%s · NightEye",
  },
  description,
  applicationName: "NightEye",
  alternates: { canonical: "/" },
  openGraph: {
    title: "NightEye",
    description,
    url: "https://nighteye.matthewlizak.pl",
    siteName: "NightEye",
    type: "website",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "NightEye — nighttime lights of the world" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "NightEye",
    description,
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
