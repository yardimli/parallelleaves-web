<?php
namespace Tests\Feature;
use Tests\TestCase;
use App\Models\User;
use App\Support\WordExport;
use App\Support\EditorialMarkers;
use Illuminate\Support\Facades\DB;
class EditorialReviewsTest extends TestCase {
    protected function setUp(): void {
        parent::setUp();
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']); DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY, user_id INTEGER)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY, book_id INTEGER)');
        $migration = require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php'); $migration->up();
        DB::table('user_books')->insert(['id'=>10,'user_id'=>7]);
        DB::table('chapters')->insert(['id'=>11,'book_id'=>10]);
        DB::table('editorial_reviews')->insert(['book_id'=>10,'chapter_id'=>11,'review_key'=>'m-1','note'=>'Check unit','status'=>'open']);
    }
    public function test_reviews_are_owned_and_can_be_resolved_and_reopened(): void {
        $this->getJson('/api/books/10/editorial-reviews')->assertUnauthorized();
        $other = new User; $other->id=8;
        $this->actingAs($other)->getJson('/api/books/10/editorial-reviews')->assertNotFound();
        $this->patchJson('/api/books/10/editorial-reviews/m-1',['status'=>'resolved'])->assertNotFound();
        $owner = new User; $owner->id=7;
        $this->actingAs($owner)->getJson('/api/books/10/editorial-reviews')->assertOk()->assertJsonPath('reviews.0.note','Check unit');
        $this->patchJson('/api/books/10/editorial-reviews/m-1',['status'=>'resolved','resolution_note'=>'Kept project convention'])->assertOk()->assertJsonPath('review.status','resolved');
        $this->patchJson('/api/books/10/editorial-reviews/m-1',['status'=>'open'])->assertOk()->assertJsonPath('review.status','open');
        $this->patchJson('/api/books/10/editorial-reviews/m-1',['status'=>'invalid'])->assertUnprocessable();
    }
    public function test_markers_are_absent_from_reader_export_and_not_from_stored_prose(): void {
        $source='<p>[[!m-1]]First <em>word</em>. [[!m-2]]Next.</p>';
        $html=WordExport::format($source);
        $this->assertStringNotContainsString('[[!', $html);
        $this->assertStringContainsString('<em>word</em>', $html);
        $this->assertSame(['m-1','m-2'],EditorialMarkers::keys($source));
    }
    public function test_migration_can_be_rolled_back(): void {
        $migration = require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php'); $migration->down();
        $owner=new User; $owner->id=7;
        $this->actingAs($owner)->getJson('/api/books/10/editorial-reviews')->assertStatus(409);
    }
}
