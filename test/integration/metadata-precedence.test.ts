import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractMetadata } from '../../src/core/metadata-extractor';
import * as secureAgent from '../../src/utils/enhanced-secure-agent';

const twitterTags = `
  <meta name="twitter:title" content="Card title">
  <meta name="twitter:description" content="Card description">
  <meta name="twitter:image" content="twitter.jpg">`;

describe('metadata precedence with the real HTML parser', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['', 'Example App'],
    ['<meta name="twitter:site" content="@example">', '@example'],
    ['<meta property="og:site_name" content="Example Site">', 'Example Site'],
  ])('uses application-name after social site names (%s)', async (socialTag, siteName) => {
    const html = `<head>${socialTag}<meta name="application-name" content="Example App"></head>`;
    vi.spyOn(axios, 'get').mockResolvedValue({ data: html });
    vi.spyOn(secureAgent, 'validateRequestSecurity')
      .mockResolvedValue({ allowed: true, allowedIPs: [], blockedIPs: [] });

    await expect(extractMetadata(`https://example.com/${encodeURIComponent(siteName)}`))
      .resolves.toMatchObject({ siteName });
  });

  it.each([
    {
      name: 'empty duplicates leave populated metadata intact',
      tags: `<meta property="og:title" content="Article"><meta property="og:title" content="">
        <meta name="twitter:description" content="Intro"><meta name="twitter:description" content="  ">`,
      title: 'Article', description: 'Intro', image: 'logo.jpg',
    },
    {
      name: 'invalid images do not hide a usable relative OG image',
      tags: `${twitterTags}
        <meta property="og:image:secure_url" content="data:,bad">
        <meta property="og:image" content="data:image/png;base64,AAAA">
        <meta property="og:image:width" content="1200">
        <meta property="og:image" content="/cover.jpg">`,
      title: 'Card title', description: 'Card description', image: 'cover.jpg',
    },
    {
      name: 'invalid Twitter images do not hide a protocol-relative image',
      tags: `<meta name="twitter:image" content="data:,bad">
        <meta name="twitter:image" content="//example.com/card.jpg">`,
      title: 'Page title', description: 'Page description', image: 'card.jpg',
    },
    {
      name: 'Twitter Card overrides ordinary HTML',
      tags: twitterTags,
      title: 'Card title', description: 'Card description', image: 'twitter.jpg',
    },
    {
      name: 'declared OG overrides Twitter per field',
      tags: `${twitterTags}
        <meta property="og:title" content="OG title">
        <meta property="og:image:url" content="og.jpg">`,
      title: 'OG title', description: 'Card description', image: 'og.jpg',
    },
    {
      name: 'an explicit OG description overrides Twitter independently of the title',
      tags: `${twitterTags}<meta property="og:description" content="OG description">`,
      title: 'Card title', description: 'OG description', image: 'twitter.jpg',
    },
    {
      name: 'ordinary HTML supplies missing fields and replaces an unusable Twitter image',
      tags: '<meta name="twitter:title" content="Card title"><meta name="twitter:image" content="data:,unusable">',
      title: 'Card title', description: 'Page description', image: 'logo.jpg',
    },
    {
      name: 'ordinary HTML supplies text when Twitter values contain only removed characters',
      tags: `<meta name="twitter:title" content="&#8203;">
        <meta name="twitter:description" content="&#8203;">`,
      title: 'Page title', description: 'Page description', image: 'logo.jpg',
    },
  ])('$name', async ({ name, tags, title, description, image }) => {
    const html = `<html><head>
      <title>Page title</title><meta name="description" content="Page description">
      ${tags}
      </head><body><img src="https://example.com/logo.jpg"></body></html>`;
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: html });
    vi.spyOn(secureAgent, 'validateRequestSecurity')
      .mockResolvedValue({ allowed: true, allowedIPs: [], blockedIPs: [] });
    const metadata = await extractMetadata(`https://example.com/${encodeURIComponent(name)}`);
    expect(metadata).toMatchObject({ title, description, image: `https://example.com/${image}` });
    expect(get).toHaveBeenCalledOnce();
    expect(secureAgent.validateRequestSecurity).toHaveBeenCalledOnce();
  });
});
