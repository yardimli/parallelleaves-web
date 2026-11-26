<?php

namespace Tests\Unit;

use App\Support\WordExport;
use DOMDocument;
use PHPUnit\Framework\TestCase;

class WordExportTest extends TestCase
{
    public function test_indents_follow_consecutive_paragraphs_and_preserve_formatting(): void
    {
        $document = new DOMDocument();
        $document->loadHTML(WordExport::format('<h1>Title</h1><p>Author</p><div><p>First</p><p style="text-align:justify">Second <em>italic</em></p><h2>Heading</h2><p>Restart</p><p style="text-indent:9pt">Custom</p></div>', '2em'));
        $paragraphs = $document->getElementsByTagName('p');
        $this->assertSame('', $paragraphs[0]->getAttribute('style'));
        $this->assertSame('', $paragraphs[1]->getAttribute('style'));
        $this->assertSame('text-align:justify;text-indent:24pt;', $paragraphs[2]->getAttribute('style'));
        $this->assertSame('', $paragraphs[3]->getAttribute('style'));
        $this->assertSame('text-indent:9pt', $paragraphs[4]->getAttribute('style'));
        $this->assertSame('italic', $document->getElementsByTagName('em')[0]->textContent);
    }

    public function test_default_disabled_and_invalid_indents(): void
    {
        $content = '<p>First</p><p>Second</p>';
        $this->assertStringContainsString('text-indent:18pt;', WordExport::format($content));
        $this->assertStringContainsString('text-indent:0pt;', WordExport::format($content, '0'));
        $this->assertStringContainsString('text-indent:18pt;', WordExport::format($content, 'invalid'));
    }
}
