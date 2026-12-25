import {
  escapeXml,
  adjustBrightness,
  wrapText,
  generateSvgGradient,
  createSvgText,
  truncateText,
} from '../../../src/utils';

describe('Utility Functions', () => {
  describe('escapeXml', () => {
    it('should escape XML special characters', () => {
      const input = 'Test <script>alert("xss")</script> & "quotes" & \'apostrophes\'';
      const expected = 'Test &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;quotes&quot; &amp; &apos;apostrophes&apos;';
      
      expect(escapeXml(input)).toBe(expected);
    });

    it('should handle empty string', () => {
      expect(escapeXml('')).toBe('');
    });

    it('should handle string with no special characters', () => {
      const input = 'Normal text with no special characters';
      expect(escapeXml(input)).toBe(input);
    });
  });

  describe('adjustBrightness', () => {
    it('should brighten hex colors', () => {
      const result = adjustBrightness('#000000', 50);
      expect(result).toBe('#7f7f7f');
    });

    it('should darken hex colors', () => {
      const result = adjustBrightness('#ffffff', -50);
      expect(result).toBe('#808080');
    });

    it('should handle RGB/RGBA colors by converting to hex and adjusting brightness', () => {
      const result = adjustBrightness('rgba(255,0,0,0.5)', 50);
      expect(result).toBe('#ff7f7f'); // rgb(255,0,0) + 50% brightness -> #ff7f7f
    });

    it('should handle named colors', () => {
      const result = adjustBrightness('red', 20);
      expect(result).toBe('#ff3333'); // red (255,0,0) + 20% brightness
    });

    it('should handle HSL colors', () => {
      const result = adjustBrightness('hsl(0, 100%, 50%)', 25); 
      expect(result).toBe('#ff4040'); // hsl(0,100%,50%) = rgb(255,0,0) + 25% brightness
    });

    it('should return original color for unparseable formats', () => {
      const invalidColor = 'invalid-color';
      expect(adjustBrightness(invalidColor, 50)).toBe(invalidColor);
    });

    it('should clamp values to valid ranges', () => {
      const result = adjustBrightness('#ffffff', 100);
      expect(result).toBe('#ffffff'); // Should stay white
    });

    it('should handle extreme negative values', () => {
      const result = adjustBrightness('#000000', -100);
      expect(result).toBe('#000000'); // Should stay black
    });
  });

  describe('wrapText', () => {
    it('fills the last line before adding an ellipsis', () => {
      expect(wrapText('two words fit', 156, 20, 1)).toEqual(['two words fit']);
      expect(wrapText('First line next words', 120, 20, 2)).toEqual([
        'First line',
        'next words',
      ]);
      expect(wrapText('First line next words overflow', 120, 20, 2)).toEqual([
        'First line',
        'next wo...',
      ]);
    });

    it('keeps consecutive oversized words within both the width and line count', () => {
      expect(wrapText('abcdefgh ijklmnop qrstuvwx', 72, 20, 2)).toEqual([
        'abc...',
        'ijk...',
      ]);
      expect(wrapText('one abcdefgh', 72, 20, 2)).toEqual(['one', 'abc...']);
    });

    it('keeps truncation within narrow widths and cuts at grapheme boundaries', () => {
      expect(wrapText('A😀BC more', 60, 20, 1)).toEqual(['A...']);
      expect(wrapText('long', 24, 20, 1)).toEqual(['..']);
      expect(wrapText('long', 0, 20, 1)).toEqual([]);
    });

    it('should wrap text to multiple lines', () => {
      const text = 'This is a very long line that should be wrapped';
      const result = wrapText(text, 200, 20, 3);
      
      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBeGreaterThan(1);
      expect(result.length).toBeLessThanOrEqual(3);
    });

    it('should respect max lines limit', () => {
      const text = 'This is a very long line of text that should definitely be wrapped across multiple lines and then truncated with ellipsis when it exceeds the maximum number of lines allowed';
      const result = wrapText(text, 200, 20, 2);
      
      expect(result.length).toBeLessThanOrEqual(2);
      if (result.length === 2) {
        expect(result[1]).toContain('...');
      }
    });

    it('should handle single word longer than line width', () => {
      const text = 'SuperLongWordThatExceedsLineWidth';
      const result = wrapText(text, 50, 20, 2);
      
      expect(result.length).toBe(1);
      expect(result[0]).toContain('...');
    });

    it('should handle empty text', () => {
      const result = wrapText('', 100, 20, 2);
      expect(result).toEqual([]);
    });

    it('should use different font multipliers', () => {
      const text = 'Test text for font comparison';
      const interResult = wrapText(text, 200, 20, 2, 'inter');
      const defaultResult = wrapText(text, 200, 20, 2, 'default');
      
      expect(Array.isArray(interResult)).toBe(true);
      expect(Array.isArray(defaultResult)).toBe(true);
      // Inter font should potentially fit more text per line (lower multiplier)
    });

    it('continues Japanese and Chinese text on the next line without spaces', () => {
      expect(wrapText('日本語のタイトルを折り返す', 100, 20, 3)).toEqual([
        '日本語のタ',
        'イトルを折',
        'り返す',
      ]);
      expect(wrapText('日本語のタイトルを折り返す', 100, 20, 2)).toEqual([
        '日本語のタ',
        'イトル...',
      ]);
      expect(wrapText('ㄅㄆㄇㄈ', 40, 20, 2)).toEqual(['ㄅㄆ', 'ㄇㄈ']);
    });

    it('keeps CJK punctuation and small kana off prohibited line edges', () => {
      expect(wrapText('今日は晴れ、明日は雨', 100, 20, 3)).toEqual(['今日は晴', 'れ、明日は', '雨']);
      expect(wrapText('彼は「東京」と言う', 60, 20, 4)).toEqual(['彼は', '「東', '京」と', '言う']);
      expect(wrapText('新しいチョコ', 80, 20, 2)).toEqual(['新しい', 'チョコ']);
      expect(wrapText('大きなデータ', 80, 20, 2)).toEqual(['大きな', 'データ']);
      expect(wrapText('你好，世界！这是“测试”标题。', 100, 20, 4)).toEqual([
        '你好，世',
        '界！这是',
        '“测试”标',
        '题。',
      ]);
    });

    it('breaks a run without any allowed break only when it is wider than the line', () => {
      expect(wrapText('すごーーーーーい', 60, 20, 4)).toEqual(['す', 'ごーー', 'ーーー', 'い']);
    });

    it('keeps Latin runs together inside CJK text and shortens only oversized ones', () => {
      expect(wrapText('Next.jsで作るブログ', 120, 20, 2)).toEqual(['Next.jsで', '作るブログ']);
      expect(wrapText('最新版のNext.jsで作る', 120, 20, 3)).toEqual([
        '最新版の',
        'Next.jsで',
        '作る',
      ]);
      expect(wrapText('詳細はhttps://example.com/postsを参照', 120, 20, 3)).toEqual([
        '詳細は',
        'https:/...',
        'を参照',
      ]);
    });

    it('breaks Korean at spaces and only between Hanja inside a word', () => {
      expect(wrapText('서울·부산 여행기', 100, 20, 2)).toEqual(['서울·부산', '여행기']);
      expect(wrapText('가나다라마바사 여행', 100, 20, 2)).toEqual(['가나다...', '여행']);
      expect(wrapText('오늘 尹대통령 발표', 100, 20, 3)).toEqual(['오늘', '尹대통령', '발표']);
      expect(wrapText('소설 「채식주의자」를 읽고', 180, 20, 3)).toEqual([
        '소설',
        '「채식주의자」를',
        '읽고',
      ]);
      expect(wrapText('韓国語の한글を学ぶ', 100, 20, 3)).toEqual(['韓国語', 'の한글を学', 'ぶ']);
      expect(wrapText('대한민국(大韓民國)의 경제', 120, 20, 3)).toEqual([
        '대한민국(大',
        '韓民國)의',
        '경제',
      ]);
    });

    it('does not split combining marks or emoji sequences in CJK text', () => {
      const decomposed = 'か\u3099き\u3099く\u3099';
      expect(wrapText(decomposed, 40, 20, 2)).toEqual(['か\u3099き\u3099', 'く\u3099']);
      expect(wrapText('家族👨‍👩‍👧‍👦写真👍🏽', 60, 20, 2)).toEqual(['家族👨‍👩‍👧‍👦', '写真👍🏽']);
    });

    it('keeps typed spaces between CJK words and adds none', () => {
      expect(wrapText('東京 夜景　写真集', 100, 20, 2)).toEqual(['東京 夜景', '写真集']);
      expect(wrapText('東京 夜景写真集', 80, 20, 3)).toEqual(['東京 夜', '景写真集']);
    });

    it('returns the whole CJK source at any line width', () => {
      const text = '「Next.js 16」で作る、最速のブログ！（第２回）新機能・設定をやさしく解説〜はじめに…';
      for (let maxWidth = 110; maxWidth <= 900; maxWidth += 7) {
        const lines = wrapText(text, maxWidth, 20, 100);
        expect(lines.join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''));
        for (const line of lines) {
          expect(line).not.toMatch(/^[」、！）・ょっー…]|[「（]$/u);
        }
      }
    });
  });

  describe('generateSvgGradient', () => {
    it('should generate linear gradient SVG', () => {
      const colors = [
        { offset: '0%', color: '#ff0000' },
        { offset: '100%', color: '#0000ff' },
      ];
      
      const result = generateSvgGradient('testGradient', colors);
      
      expect(result).toContain('<linearGradient id="testGradient"');
      expect(result).toContain('stop-color:#ff0000');
      expect(result).toContain('stop-color:#0000ff');
      expect(result).toContain('offset="0%"');
      expect(result).toContain('offset="100%"');
    });

    it('should handle vertical direction', () => {
      const colors = [{ offset: '0%', color: '#000000' }];
      const result = generateSvgGradient('verticalGrad', colors, 'vertical');
      
      expect(result).toContain('y2="100%"');
    });

    it('should handle opacity values', () => {
      const colors = [
        { offset: '0%', color: '#ff0000', opacity: 0.5 },
      ];
      
      const result = generateSvgGradient('opacityGrad', colors);
      expect(result).toContain('stop-opacity:0.5');
    });
  });

  describe('createSvgText', () => {
    it('should create SVG text element', () => {
      const result = createSvgText('Hello World', 100, 200, 'title-class');
      
      expect(result).toContain('<text');
      expect(result).toContain('x="100"');
      expect(result).toContain('y="200"');
      expect(result).toContain('class="title-class"');
      expect(result).toContain('Hello World');
      expect(result).toContain('</text>');
    });

    it('should escape XML in content', () => {
      const result = createSvgText('Test <script>', 0, 0);
      expect(result).toContain('Test &lt;script&gt;');
    });

    it('should handle additional attributes', () => {
      const result = createSvgText('Text', 0, 0, 'class', {
        'text-anchor': 'middle',
        'font-size': 16,
      });
      
      expect(result).toContain('text-anchor="middle"');
      expect(result).toContain('font-size="16"');
    });

    it('should work without className', () => {
      const result = createSvgText('Text', 50, 75);
      expect(result).toContain('<text x="50" y="75"');
      expect(result).not.toContain('class=');
    });
  });

  describe('truncateText', () => {
    it('should truncate long text', () => {
      const text = 'This is a very long text that should be truncated';
      const result = truncateText(text, 20);
      
      expect(result.length).toBe(20);
      expect(result).toContain('...');
    });

    it('should not truncate short text', () => {
      const text = 'Short text';
      const result = truncateText(text, 20);
      
      expect(result).toBe(text);
    });

    it('should handle custom ellipsis', () => {
      const text = 'Long text here';
      const result = truncateText(text, 10, ' [more]');
      
      expect(result).toContain('[more]');
    });

    it('should handle edge case where max length equals text length', () => {
      const text = 'Exact length';
      const result = truncateText(text, text.length);
      
      expect(result).toBe(text);
    });
  });
});
