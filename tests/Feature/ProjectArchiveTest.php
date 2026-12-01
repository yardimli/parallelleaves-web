<?php
namespace Tests\Feature;

use App\Models\User;
use App\Services\ProjectArchive;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;
use ZipArchive;

class ProjectArchiveTest extends TestCase
{
    private array $paths = [];
    protected function tearDown(): void { foreach ($this->paths as $p) @unlink($p); parent::tearDown(); }
    private function archive(array $overrides = []): string
    {
        $path = tempnam(sys_get_temp_dir(), 'pl-test-'); $this->paths[] = $path;
        $zip = new ZipArchive(); $zip->open($path, ZipArchive::OVERWRITE);
        $files = [
            'manifest.json' => ['format'=>'parallel-leaves-project','version'=>1],
            'book.json' => ['id'=>99,'user_id'=>999,'title'=>'Bu da Su','author'=>'Inger Bråtveit','source_language'=>'Norwegian (Nynorsk)','target_language'=>'Turkish','codex_content'=>'Family notes','style_analysis_content'=>'Preserve tense'],
            'chapters.json' => [['title'=>'I 01','source_content'=>'<p onclick="bad()">Vatn <em>og</em> sjø.</p><script>alert(1)</script>','target_content'=>'<p>Su ve deniz.</p>','chapter_order'=>1,'status'=>'draft']],
            'book-blocks.json' => [['marker_id'=>1,'source_text'=>'stale','target_text'=>'stale']],
            'translation-memory.json' => [['source_sentence'=>'mor','original_target_sentence'=>'anne']],
        ];
        foreach (array_replace($files, $overrides) as $name=>$value) $zip->addFromString($name, json_encode($value));
        $zip->close(); return $path;
    }
    public function test_reads_unicode_emphasis_and_removes_active_html(): void
    {
        $data = (new ProjectArchive)->read($this->archive());
        $this->assertSame('<p>Vatn <em>og</em> sjø.</p>', $data['chapters'][0]['source_content']);
        $this->assertSame('Vatn og sjø.', $data['blocks'][0]['source_text']);
        $this->assertSame('Su ve deniz.', $data['blocks'][0]['target_text']);
    }
    public function test_rejects_path_traversal(): void
    {
        $this->expectException(ValidationException::class);
        (new ProjectArchive)->read($this->archive(['../book.json'=>[]]));
    }
    public function test_human_handoff_keeps_blank_target_and_strips_editor_markers_from_block_text(): void
    {
        $data = (new ProjectArchive)->read($this->archive(['chapters.json'=>[
            ['title'=>'IV human handoff','source_content'=>'<p>[[#1]]Human source location{{#1}}</p>','target_content'=>'','chapter_order'=>1,'status'=>'human_translation_required'],
        ]]));
        $this->assertSame('', $data['blocks'][0]['target_text']);
        $this->assertSame('Human source location', $data['blocks'][0]['source_text']);
        $this->assertSame('human_translation_required', $data['chapters'][0]['status']);
    }
    public function test_rejects_unsupported_version(): void
    {
        $this->expectException(ValidationException::class);
        (new ProjectArchive)->read($this->archive(['manifest.json'=>['format'=>'parallel-leaves-project','version'=>99]]));
    }
    public function test_rejects_duplicate_block_ids(): void
    {
        $this->expectException(ValidationException::class);
        (new ProjectArchive)->read($this->archive(['book-blocks.json'=>[
            ['marker_id'=>1,'source_text'=>'a','target_text'=>'b'], ['marker_id'=>1,'source_text'=>'c','target_text'=>'d'],
        ]]));
    }
    public function test_import_is_owned_by_current_user_and_preserves_reference_memory(): void
    {
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']); DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT, author TEXT, source_language TEXT, target_language TEXT, status TEXT, codex_content TEXT, codex_status TEXT, style_analysis_content TEXT, style_analysis_status TEXT, style_analysis_percent INTEGER, created_at TEXT, updated_at TEXT)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, title TEXT, source_content TEXT, target_content TEXT, status TEXT, chapter_order INTEGER, created_at TEXT, updated_at TEXT)');
        DB::statement('CREATE TABLE user_book_blocks (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, marker_id INTEGER, source_text TEXT, target_text TEXT, machine_target_text TEXT, is_analyzed INTEGER)');
        DB::statement('CREATE TABLE user_books_translation_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, block_id INTEGER, source_sentence TEXT, original_target_sentence TEXT, edited_target_sentence TEXT)');
        $service = new ProjectArchive; $book = $service->import($service->read($this->archive()), 7);
        $this->assertSame(7, $book->user_id); $this->assertNotEquals(99, $book->id);
        $this->assertSame('draft', $book->status);
        $this->assertSame('anne', DB::table('user_books_translation_memory')->value('original_target_sentence'));
        $this->assertSame('anne', DB::table('user_books_translation_memory')->value('edited_target_sentence'));
        $this->assertSame('<p>Su ve deniz.</p>', DB::table('chapters')->value('target_content'));
        // A failed insert must roll back the entire new book.
        DB::statement('DROP TABLE user_books_translation_memory');
        try { $service->import($service->read($this->archive()), 7); $this->fail('Expected failure'); } catch (\Illuminate\Database\QueryException $e) {}
        $this->assertSame(1, DB::table('user_books')->count());
        $this->assertSame(1, DB::table('chapters')->count());
    }
    public function test_import_requires_login(): void
    {
        $this->postJson('/books/import-project')->assertUnauthorized();
    }

    private function reviewedArchive(array $overrides = []): string {
        return $this->archive(array_replace([
            'manifest.json'=>['format'=>'parallel-leaves-project','version'=>2],
            'chapters.json'=>[['title'=>'I','source_content'=>'<p>[[#1]][[!m-1]]Norsk{{#1}}</p>','target_content'=>'<p>[[#1]][[!m-1]]Türkçe{{#1}}</p>','chapter_order'=>1,'status'=>'draft']],
            'editorial-reviews.json'=>[['review_key'=>'m-1','chapter_order'=>1,'note'=>'Check unit','source_quote'=>'Norsk','target_quote'=>'Türkçe','origin'=>'human_reference','status'=>'open']],
        ],$overrides));
    }
    public function test_review_archive_validates_anchors_and_keeps_memory_text_clean(): void {
        $data=(new ProjectArchive)->read($this->reviewedArchive());
        $this->assertSame('Norsk',$data['blocks'][0]['source_text']);
        $this->assertSame('Türkçe',$data['blocks'][0]['target_text']);
        $this->assertStringContainsString('[[!m-1]]',$data['chapters'][0]['target_content']);
        $this->assertSame('Check unit',$data['reviews'][0]['note']);
    }
    public function test_review_without_matching_anchor_is_rejected(): void {
        $this->expectException(ValidationException::class);
        (new ProjectArchive)->read($this->reviewedArchive(['editorial-reviews.json'=>[['review_key'=>'missing','chapter_order'=>1,'note'=>'Missing','origin'=>'translation','status'=>'open']]]));
    }
    public function test_unknown_marker_is_rejected_instead_of_silently_dropping_reviews(): void {
        $this->expectException(ValidationException::class);
        (new ProjectArchive)->read($this->reviewedArchive(['editorial-reviews.json'=>[]]));
    }
    public function test_reviews_import_with_remapped_ids_and_missing_migration_fails_before_writes(): void {
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']); DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT, author TEXT, source_language TEXT, target_language TEXT, status TEXT, codex_content TEXT, codex_status TEXT, style_analysis_content TEXT, style_analysis_status TEXT, style_analysis_percent INTEGER, created_at TEXT, updated_at TEXT)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, title TEXT, source_content TEXT, target_content TEXT, status TEXT, chapter_order INTEGER, created_at TEXT, updated_at TEXT)');
        DB::statement('CREATE TABLE user_book_blocks (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, marker_id INTEGER, source_text TEXT, target_text TEXT, machine_target_text TEXT, is_analyzed INTEGER)');
        DB::statement('CREATE TABLE user_books_translation_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, block_id INTEGER, source_sentence TEXT, original_target_sentence TEXT, edited_target_sentence TEXT)');
        $service=new ProjectArchive; $data=$service->read($this->reviewedArchive());
        try { $service->import($data,7); $this->fail('Migration must be required'); } catch (ValidationException $e) { $this->assertStringContainsString('migrate',json_encode($e->errors())); }
        $this->assertSame(0,DB::table('user_books')->count());
        $migration=require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php'); $migration->up();
        $book=$service->import($data,7); $review=DB::table('editorial_reviews')->first();
        $this->assertSame($book->id,$review->book_id);
        $this->assertSame($book->chapters()->first()->id,$review->chapter_id);
        $this->assertSame('m-1',$review->review_key);
        $this->assertSame('open',$review->status);
    }
}
