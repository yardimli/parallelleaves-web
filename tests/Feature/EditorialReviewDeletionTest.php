<?php
namespace Tests\Feature;
use Tests\TestCase;
use App\Models\User;
use Illuminate\Support\Facades\DB;

class EditorialReviewDeletionTest extends TestCase {
    protected function setUp(): void {
        parent::setUp();
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']); DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY, user_id INTEGER)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY, book_id INTEGER, source_content TEXT, target_content TEXT, created_at TEXT, updated_at TEXT)');
        (require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php'))->up();
        DB::table('user_books')->insert([['id'=>10,'user_id'=>7],['id'=>20,'user_id'=>8]]);
        foreach ([[11,10],[12,20],[13,10]] as [$id,$book]) DB::table('chapters')->insert(['id'=>$id,'book_id'=>$book,'source_content'=>'<p>[[!m-1]]Norsk <em>tekst</em> [[!m-2]]</p>','target_content'=>'<p>[[!m-1]]Türkçe <strong>metin</strong> [[!m-2]]</p>']);
        foreach ([[10,11,'m-1'],[10,11,'m-2'],[20,12,'m-1']] as [$book,$chapter,$key]) DB::table('editorial_reviews')->insert(['book_id'=>$book,'chapter_id'=>$chapter,'review_key'=>$key,'note'=>'Keep wording','status'=>'open']);
    }
    private function owner(): void { $u=new User; $u->id=7; $this->actingAs($u); }
    public function test_deletion_requires_owner_and_explicit_confirmation(): void {
        $url='/api/books/10/editorial-reviews/m-1';
        $this->deleteJson($url,['confirmed'=>true])->assertUnauthorized();
        $u=new User; $u->id=8; $this->actingAs($u)->deleteJson($url,['confirmed'=>true])->assertNotFound();
        $this->owner();
        $this->deleteJson($url)->assertUnprocessable();
        $this->deleteJson($url,['confirmed'=>false])->assertUnprocessable();
        $this->assertSame(3,DB::table('editorial_reviews')->count());
        $this->assertStringContainsString('[[!m-1]]',DB::table('chapters')->where('id',11)->value('source_content'));
    }
    public function test_deletion_removes_both_markers_and_copies_but_preserves_prose_other_notes_and_other_books(): void {
        $this->owner();
        $this->deleteJson('/api/books/10/editorial-reviews/m-1',['confirmed'=>true])->assertOk()->assertJsonPath('deleted',true);
        $this->assertSame(2,DB::table('editorial_reviews')->count());
        foreach ([11,13] as $id) {
            $c=DB::table('chapters')->where('id',$id)->first();
            $this->assertSame('<p>Norsk <em>tekst</em> [[!m-2]]</p>',$c->source_content);
            $this->assertSame('<p>Türkçe <strong>metin</strong> [[!m-2]]</p>',$c->target_content);
        }
        $this->assertStringContainsString('[[!m-1]]',DB::table('chapters')->where('id',12)->value('target_content'));
        $this->getJson('/api/books/10/editorial-reviews')->assertOk()->assertJsonCount(1,'reviews')->assertJsonPath('reviews.0.review_key','m-2');
        $this->deleteJson('/api/books/10/editorial-reviews/m-1',['confirmed'=>true])->assertNotFound();
    }
    public function test_stale_autosave_cannot_restore_deleted_markers_but_keeps_new_edits(): void {
        $this->owner();
        $this->deleteJson('/api/books/10/editorial-reviews/m-1',['confirmed'=>true])->assertOk();
        foreach (['source_content','target_content'] as $field) {
            $this->postJson('/api/chapters/update-field',['args'=>[['chapterId'=>11,'field'=>$field,'value'=>'<p>[[!m-1]]Fresh edit [[!m-2]]</p>']]])->assertOk()->assertJsonPath('success',true);
            $this->assertSame('<p>Fresh edit [[!m-2]]</p>',DB::table('chapters')->where('id',11)->value($field));
        }
    }
}
