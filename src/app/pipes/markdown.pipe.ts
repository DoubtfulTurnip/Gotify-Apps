import {Pipe, PipeTransform} from "@angular/core";
import {DomSanitizer} from "@angular/platform-browser";

@Pipe({
  standalone: false,
  name: "markdown",
})
export class MarkdownPipe implements PipeTransform {
  constructor(private sanitizer: DomSanitizer) {}

  private escapeHtml(text: string): string {
    const map: { [key: string]: string } = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return text.replace(/[&<>"']/g, (m) => map[m]);
  }

  private decodeEscapedMarkdownValue(value: string): string {
    return value.replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }

  private canonicalHttpUrl(value: string): string | null {
    try {
      const parsed = new URL(this.decodeEscapedMarkdownValue(value));
      return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname && !parsed.username && !parsed.password ? parsed.href : null;
    } catch (_) {
      return null;
    }
  }
  private buildImageTag(url: string, alt: string, block: boolean, loadImages: boolean, destination?: string): string {
    const canonicalUrl = this.canonicalHttpUrl(url);
    const encodedAlt = this.escapeHtml(this.decodeEscapedMarkdownValue(alt));
    if (!canonicalUrl) {
      return block ? `<div class="md-image-block">${encodedAlt}</div>` : encodedAlt;
    }
    if (!loadImages) {
      const placeholder = '<span class="md-image-placeholder">Remote image blocked' +
        (encodedAlt ? ': ' + encodedAlt : '') + '</span>';
      return block ? '<div class="md-image-block">' + placeholder + '</div>' : placeholder;
    }
    const encodedUrl = this.escapeHtml(canonicalUrl);
    const imgTag = `<img src="${encodedUrl}" alt="${encodedAlt}" class="md-image" loading="lazy">`;
    const targetUrl = destination === undefined ? canonicalUrl : this.canonicalHttpUrl(destination);
    const linked = targetUrl ? `<a href="${this.escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" class="md-image-link">${imgTag}</a>` : imgTag;
    return block ? `<div class="md-image-block">${linked}</div>` : linked;
  }
  private link(url: string, label: string): string {
    const canonicalUrl = this.canonicalHttpUrl(url);
    return canonicalUrl
      ? `<a href="${this.escapeHtml(canonicalUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
  }

  // Only tokenize escaped text, before formatting or producing HTML. This keeps
  // underscores in URLs intact and never linkifies HTML attributes or code.
  private parseInlineMarkdown(text: string, loadImages: boolean, plain = false): string {
    const parts: string[] = [];
    let marker = "\uE000";
    while (text.includes(marker)) marker += "\uE000";
    const restore = (value: string) => value.replace(new RegExp(marker + "(\\d+)\\uE001", "g"), (_, i) => parts[Number(i)]);
    const protect = (html: string) => marker + (parts.push(html) - 1) + "\uE001";
    if (!plain) {
      text = text.replace(/`([^`]+)`/g, (_, value) => protect(`<code>${value}</code>`));
      // Linked images are a single token, preserving consent and the outer destination.
      text = text.replace(/\[!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)\]\(((?:[^()\n]|\([^()\n]*\))+)\)/g,
        (_, alt, url, target) => protect(this.buildImageTag(url, restore(alt), false, loadImages, target)));
      text = text.replace(/(!?)\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)/g, (_, image, label, url) =>
        protect(image ? this.buildImageTag(url, restore(label), false, loadImages) : this.link(url, restore(this.formatInline(label)))));
      text = text.replace(/&lt;(https?:\/\/(?:(?!&gt;|&lt;|&quot;|&#39;)[^\s])+)&gt;/gi,
        (_, url) => protect(this.link(url, url)));
    }
    text = text.replace(/(^|[\s(\[>]|&lt;|&quot;|&#39;)(https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<>"'])+)/gi,
      (_, prefix, candidate) => {
        let url = candidate, suffix = "";
        while (/[.,!?;:]$/.test(url) || (url.endsWith(")") && (url.match(/\)/g)||[]).length > (url.match(/\(/g)||[]).length) || url.endsWith("]")) {
          suffix = url.slice(-1) + suffix; url = url.slice(0,-1);
        }
        return prefix + protect(this.link(url,url)) + suffix;
      });
    if (!plain) text = this.formatInline(text).replace(/\n/g, "<br>");
    return restore(text);
  }

  private formatInline(text: string): string {
    return text.replace(/~~([^~]+)~~/g, "<del>$1</del>")
      .replace(/\*\*([^\*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/\*([^\*]+)\*/g, "<em>$1</em>")
      .replace(/_([^_]+)_/g, "<em>$1</em>");
  }

  private parseBlockMarkdown(text: string, loadImages: boolean): string {
    let html = "";
    const lines = text.split("\n");
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // Empty lines
      if (!trimmed) {
        i++;
        continue;
      }

      // Code blocks (```)
      if (trimmed.startsWith("```")) {
        const langMatch = trimmed.match(/^```(\w+)?/);
        const lang = langMatch && langMatch[1] ? ` class="language-${this.escapeHtml(langMatch[1])}"` : "";
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(this.escapeHtml(lines[i]));
          i++;
        }
        html += `<pre><code${lang}>${codeLines.join("\n")}</code></pre>`;
        i++; // Skip closing ```
        continue;
      }

      // Horizontal rule (---, ***, ___)
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        html += "<hr>";
        i++;
        continue;
      }

      // Headers (#, ##, ###, etc.)
      const headerMatch = trimmed.match(/^(#+)\s+(.+)$/);
      if (headerMatch) {
        const level = Math.min(headerMatch[1].length, 6);
        const content = this.parseInlineMarkdown(this.escapeHtml(headerMatch[2]), loadImages);
        html += `<h${level}>${content}</h${level}>`;
        i++;
        continue;
      }

      // Block-level image (line is only an image)
      const imageMatch = trimmed.match(/^!\[([^\]]*)\]\(([^\)]+)\)$/);
      if (imageMatch) {
        const alt = this.escapeHtml(imageMatch[1]);
        const url = this.escapeHtml(imageMatch[2]);
        html += this.buildImageTag(url, alt, true, loadImages);
        i++;
        continue;
      }

      // Block quotes (>)
      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          const quoteLine = lines[i].trim().substring(1).trim();
          quoteLines.push(quoteLine);
          i++;
        }
        const quoteContent = this.parseInlineMarkdown(this.escapeHtml(quoteLines.join("\n")), loadImages);
        html += `<blockquote>${quoteContent}</blockquote>`;
        continue;
      }

      // Unordered lists (-, *, +)
      if (/^[\-\*\+]\s+/.test(trimmed)) {
        html += "<ul>";
        while (i < lines.length && /^[\-\*\+]\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^[\-\*\+]\s+/, "");
          const content = this.parseInlineMarkdown(this.escapeHtml(itemText), loadImages);
          html += `<li>${content}</li>`;
          i++;
        }
        html += "</ul>";
        continue;
      }

      // Ordered lists (1., 2., etc.)
      if (/^\d+\.\s+/.test(trimmed)) {
        html += "<ol>";
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^\d+\.\s+/, "");
          const content = this.parseInlineMarkdown(this.escapeHtml(itemText), loadImages);
          html += `<li>${content}</li>`;
          i++;
        }
        html += "</ol>";
        continue;
      }

      // Paragraphs
      const content = this.parseInlineMarkdown(this.escapeHtml(trimmed), loadImages);
      html += `<p>${content}</p>`;
      i++;
    }

    return html;
  }

  public transform(value: string, loadImages = false, plain = false): string {
    if (!value) {
      return "";
    }
    try {
      const html = plain ? this.parseInlineMarkdown(this.escapeHtml(value), false, true) : this.parseBlockMarkdown(value, loadImages);
      return html;
    } catch (error) {
      // Fall back to escaped plain text without logging the message.
      return this.escapeHtml(value);
    }
  }
}