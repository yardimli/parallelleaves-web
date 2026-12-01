<?php
namespace Tests\Feature;
use Tests\TestCase;
use App\Models\User;
use App\Models\UserBook;
use Illuminate\Support\Facades\DB;

class BookOrderingTest extends TestCase {
    protected function setUp(): void {
        parent::setUp();
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']); DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT, updated_at TEXT)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY, book_id INTEGER, source_content TEXT, target_content TEXT, chapter_order INTEGER)');
        DB::statement('CREATE TABLE images (id INTEGER PRIMARY KEY, book_id INTEGER, image_local_path TEXT)');
        (require database_path('migrations/2026_12_01_000002_add_sort_order_to_user_books.php'))->up();
        foreach ([[1,7,'2026-01-01'],[2,7,'2026-02-01'],[3,7,'2026-03-01'],[4,8,'2026-04-01']] as [$id,$user,$date]) DB::table('user_books')->insert(['id'=>$id,'user_id'=>$user,'title'=>'Book '.$id,'updated_at'=>$date]);
    }
    private function owner(): void { $u=new User; $u->id=7; $this->actingAs($u); }
    public function test_order_persists_in_listing_without_changing_dates_or_other_users(): void {
        $this->owner();
        $this->assertSame([3,2,1],UserBook::where('user_id',7)->dashboardOrder()->pluck('id')->all());
        $this->postJson('/api/books/reorder',['book_ids'=>[2,1,3]])->assertOk();
        $this->assertSame([2,1,3],UserBook::where('user_id',7)->dashboardOrder()->pluck('id')->all());
        $this->postJson('/api/books/with-covers')->assertOk()->assertJsonPath('data.0.id',2)->assertJsonPath('data.1.id',1)->assertJsonPath('data.2.id',3);
        $this->assertSame('2026-01-01',DB::table('user_books')->where('id',1)->value('updated_at'));
        $this->assertNull(DB::table('user_books')->where('id',4)->value('sort_order'));
        DB::table('user_books')->insert(['id'=>5,'user_id'=>7,'title'=>'New','updated_at'=>'2026-12-01']);
        $this->assertSame([2,1,3,5],UserBook::where('user_id',7)->dashboardOrder()->pluck('id')->all());
    }
    public function test_reorder_rejects_anonymous_foreign_duplicate_or_stale_lists_without_partial_changes(): void {
        $this->postJson('/api/books/reorder',['book_ids'=>[1,2,3]])->assertUnauthorized();
        $this->owner();
        foreach ([[1,2,4],[1,1,3],[1,2],[],[1,2,999]] as $ids) $this->postJson('/api/books/reorder',['book_ids'=>$ids])->assertUnprocessable();
        $this->assertSame(0,DB::table('user_books')->whereNotNull('sort_order')->count());
    }
    public function test_missing_migration_preserves_listing_and_reports_action_needed(): void {
        (require database_path('migrations/2026_12_01_000002_add_sort_order_to_user_books.php'))->down();
        $this->owner();
        $this->assertSame([3,2,1],UserBook::where('user_id',7)->dashboardOrder()->pluck('id')->all());
        $this->postJson('/api/books/reorder',['book_ids'=>[1,2,3]])->assertStatus(409);
    }
    public function test_dashboard_counts_source_blocks_across_chapters(): void {
        $this->owner();
        DB::table('chapters')->insert([
            ['id'=>1,'book_id'=>3,'source_content'=>'[[#1]]One two three{{#1}}[[#2]]Four{{#2}}','target_content'=>'[[#1]]Bir{{#1}}','chapter_order'=>1],
            ['id'=>2,'book_id'=>3,'source_content'=>'[[#1]]Five{{#1}}','target_content'=>'[[#1]]Bes{{#1}}','chapter_order'=>2],
        ]);
        $this->postJson('/api/books/with-covers')->assertOk()
            ->assertJsonPath('data.0.id',3)
            ->assertJsonPath('data.0.source_block_count',3)
            ->assertJsonPath('data.0.translated_block_count',2)->assertJsonPath('data.0.word_count_difference',-50);
    }
    public function test_rendered_dashboard_uses_blocks_despite_different_word_counts(): void {
        $this->owner();
        DB::statement('ALTER TABLE user_books ADD COLUMN author TEXT');
        DB::statement('ALTER TABLE user_books ADD COLUMN created_at TEXT');
        DB::table('chapters')->insert([
            ['id'=>1,'book_id'=>3,'source_content'=>'[[#1]]'.str_repeat('source ',100).'{{#1}}','target_content'=>'[[#1]]Bir{{#1}}','chapter_order'=>1],
            ['id'=>2,'book_id'=>3,'source_content'=>'[[#2]]More source words{{#2}}','target_content'=>'[[#2]]Iki{{#2}}','chapter_order'=>2],
        ]);
        $this->get('/dashboard')->assertOk()
            ->assertSee('js-word-difference">-98.1%</div>', false)
            ->assertSee('js-progress-percent">100%</span>', false)
            ->assertSee('js-progress-bar" value="100"', false);
        DB::table('chapters')->where('id',2)->update(['target_content'=>'']);
        $this->get('/dashboard')->assertOk()
            ->assertSee('js-progress-percent">50%</span>', false);
    }
}
