<?php
namespace Tests\Unit;
use App\Support\TranslationProgress;
use PHPUnit\Framework\TestCase;

class TranslationProgressTest extends TestCase
{
    public function test_missing_empty_and_unrelated_target_blocks_do_not_count(): void
    {
        $source = '[[#1]]One{{#1}}[[#2]]Two{{#2}}[[#3]]Three{{#3}}[[#4]]Four{{#4}}';
        $target = '[[#1]]Bir{{#1}}[[#2]]<p>&nbsp;[[!r-0001]]</p>{{#2}}[[#99]]Extra{{#99}}';
        $this->assertSame(['source'=>4,'translated'=>1], TranslationProgress::counts($source,$target));
        $this->assertSame(['source'=>4,'translated'=>0], TranslationProgress::counts($source,''));
    }
    public function test_length_formatting_and_duplicates_do_not_distort_progress(): void
    {
        $source = '[[<b>#1</b>]]'.str_repeat('word ',100).'{{#1}}[[#2]]Second{{#2}}';
        $target = '[[#1]]Bir{{#1}}[[#1]]Bir{{#1}}[[#2]]'.str_repeat('word ',500).'{{#2}}';
        $this->assertSame(['source'=>2,'translated'=>2], TranslationProgress::counts($source,$target));
    }
    public function test_legacy_chapters_and_empty_source(): void
    {
        $this->assertSame(['source'=>1,'translated'=>1], TranslationProgress::counts('Original text','Short'));
        $this->assertSame(['source'=>1,'translated'=>0], TranslationProgress::counts('Original text','<p>&nbsp;</p>'));
        $this->assertSame(['source'=>0,'translated'=>0], TranslationProgress::counts('', 'Extra'));
    }
    public function test_incomplete_target_does_not_swallow_another_block(): void
    {
        $this->assertSame(['source'=>2,'translated'=>1], TranslationProgress::counts('[[#1]]One{{#1}}[[#2]]Two{{#2}}','[[#1]][[#2]]Iki{{#2}}{{#1}}'));
    }
}
