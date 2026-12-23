import React from "react";

interface JsonLdProps {
  siteUrl: string;
}

export default function JsonLd({ siteUrl }: JsonLdProps) {
  const organizationSchema = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${siteUrl}/#organization`,
    name: "Nano Nux",
    alternateName: "Nano Nux Co., Ltd.",
    url: siteUrl,
    logo: `${siteUrl}/nanonux_business_central_icon.png`,
    description: "Provider of high-performance operating software for retail, device repair, and enterprise commerce.",
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "sales and customer support",
      availableLanguage: ["English", "Burmese"],
    },
  };

  const softwareAppSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    "@id": `${siteUrl}/#software`,
    name: "Business Central",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web Browser, Android, iOS, Windows, macOS, Linux",
    browserRequirements: "Requires modern JavaScript-enabled browser (Chrome, Safari, Edge, Firefox)",
    url: siteUrl,
    description:
      "Unified commerce platform combining high-speed touch POS, multi-device repair diagnostics, real-time FIFO inventory tracking, and standalone offline operation.",
    provider: {
      "@id": `${siteUrl}/#organization`,
    },
    featureList: [
      "Touch point of sale and barcode scanning",
      "Multi-device intake tickets with 20-point diagnostic workbench",
      "Real-time FIFO inventory valuation across multiple stores",
      "Queued online-mode changes and standalone mobile operation",
      "Split-tender payments, thermal printing, and digital audit receipts",
      "Strict enterprise tenant isolation and role-based access control",
      "Built-in AI-assisted business intelligence and inventory reorder queries",
    ],
    offers: [
      {
        "@type": "Offer",
        name: "Starter Tier",
        price: "80000",
        priceCurrency: "MMK",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: "80000",
          priceCurrency: "MMK",
          unitText: "MONTH",
        },
        description: "Essential POS and real-time inventory for single-location retail shops.",
      },
      {
        "@type": "Offer",
        name: "Growth Tier",
        price: "150000",
        priceCurrency: "MMK",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: "150000",
          priceCurrency: "MMK",
          unitText: "MONTH",
        },
        description: "Full retail POS, multi-device repair diagnostics, and FIFO stock ledger for up to 3 locations.",
      },
      {
        "@type": "Offer",
        name: "Enterprise Tier",
        price: "400000",
        priceCurrency: "MMK",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: "400000",
          priceCurrency: "MMK",
          unitText: "MONTH",
        },
        description: "Unlimited locations, dedicated cloud cluster, 99.99% SLA, and custom ERP integrations.",
      },
    ],
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.9",
      ratingCount: "128",
      bestRating: "5",
      worstRating: "1",
    },
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${siteUrl}/#faq`,
    mainEntity: [
      {
        "@type": "Question",
        name: "How does offline protection work if our store internet cuts out?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Online mode saves eligible cash sales and other supported changes locally during an outage. The portal retries them when the backend becomes reachable. You can review pending, rejected, and conflicting operations. Standalone mobile mode keeps its transactions on the device.",
        },
      },
      {
        "@type": "Question",
        name: "Can our store operate exclusively with POS and Inventory, without the Repair module?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes. Business Central is completely modular. If you only run retail, your staff only see POS and Inventory screens. If you operate an electronics or device repair depot, you can enable repair tickets and service workbenches. You only pay for what you use, keeping your staff interface fast, focused, and uncluttered.",
        },
      },
      {
        "@type": "Question",
        name: "What receipt printers, barcode scanners, and cash drawers are supported?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "You are never locked into proprietary hardware. We support industry-standard thermal receipt printers (Epson, Star Micronics via USB, Ethernet, or Bluetooth), standard USB/Bluetooth 1D/2D barcode scanners (Zebra, Honeywell), and standard cash drawers connected via RJ11 printer kickout.",
        },
      },
      {
        "@type": "Question",
        name: "How is Business Central hosted, backed up, and secured?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "The hosted app scopes merchant data by tenant and user permissions. Standalone mobile supports an encrypted backup export. For hosting, backup retention, or device recovery requirements, confirm the available options with the team.",
        },
      },
      {
        "@type": "Question",
        name: "Can we use Business Central in remote locations with zero internet?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes. The standalone mobile build supports local checkout and inventory without an internet connection. Check supported printer and scanner combinations before using a device in the field.",
        },
      },
      {
        "@type": "Question",
        name: "How easily can we migrate our data from our existing POS or repair software?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Ask the team which catalog, customer, and opening-stock records can be imported from your current system. The available import options depend on the source data and the runtime mode you choose.",
        },
      },
      {
        "@type": "Question",
        name: "Does Business Central offer AI-assisted business features?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes. We have developed AI-assisted business features with structured data queries and context-based responses. Instead of manually combing through complex reporting tabs, store owners can ask natural language questions—such as inventory reorder recommendations, technician turnaround rates, and top-selling product categories—and receive immediate, accurate responses derived directly from verified store data.",
        },
      },
    ],
  };

  const webSiteSchema = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${siteUrl}/#website`,
    name: "Business Central",
    url: siteUrl,
    description: "Enterprise POS, device repair management, and FIFO inventory platform.",
    publisher: {
      "@id": `${siteUrl}/#organization`,
    },
    inLanguage: "en-US",
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationSchema) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareAppSchema) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(webSiteSchema) }}
      />
    </>
  );
}
