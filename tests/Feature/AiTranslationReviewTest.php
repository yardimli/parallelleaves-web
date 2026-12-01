<?php
namespace Tests\Feature;
use Tests\TestCase;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Cache;

class AiTranslationReviewTest extends TestCase {
    private string $html='<p>[[#1]]Bir <em>yanlış</em> sözcük.{{#1}}</p><p>[[#2]]İkinci blok.{{#2}}</p>';
    protected function setUp(): void {
        parent::setUp();
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:','cache.default'=>'array']);DB::purge('sqlite');Cache::flush();
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY, user_id INTEGER, codex_content TEXT)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY, book_id INTEGER, source_content TEXT, target_content TEXT, updated_at TEXT)');
        (require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php'))->up();
        DB::table('user_books')->insert(['id'=>10,'user_id'=>7,'codex_content'=>'Use established terminology.']);
        DB::table('chapters')->insert(['id'=>11,'book_id'=>10,'source_content'=>'<p>[[#1]]Et galt ord.{{#1}}</p><p>[[#2]]Andre blokk.{{#2}}</p>','target_content'=>$this->html]);
        Http::preventStrayRequests();
        $this->fake();
    }
    private function fake(?array $findings=null): void {
        Http::swap(new \Illuminate\Http\Client\Factory()); Http::preventStrayRequests(); Http::fake([
            '*/models'=>Http::response(['data'=>[['id'=>'openai/gpt-6-sol','name'=>'Sol'],['id'=>'openai/gpt-6-terra','name'=>'Terra'],['id'=>'openai/gpt-6-astra','name'=>'Astra'],['id'=>'openai/gpt-6-sol-pro','name'=>'Sol Pro'],['id'=>'openai/gpt-6-astra-batch','name'=>'Astra Batch'],['id'=>'openai/gpt-6-terra-special','name'=>'Terra PRO'],['id'=>'openai/gpt-6-sol-special','name'=>'Sol BATCH'],['id'=>'other/sol','name'=>'Sol'],['id'=>'openai/other','name'=>'Other']]]),
            '*/chat/completions'=>Http::response(['choices'=>[['message'=>['content'=>json_encode(['reviews'=>$findings ?? [['note'=>'Yazımı kontrol edin.','source_quote'=>'galt ord','target_quote'=>'yanlış sözcük']]])]]]])
        ]);
    }
    private function owner(): void {$u=new User;$u->id=7;$u->openrouter_api_key='test-key';$this->actingAs($u);}
    private function payload(): array {return ['chapter_id'=>11,'block'=>1,'model'=>'openai/gpt-6-sol','prompt'=>'Check spelling and consistency.','target_html'=>DB::table('chapters')->where('id',11)->value('target_content')];}
    public function test_models_are_restricted_and_review_adds_persistent_anchor_without_rewriting(): void {
        $this->owner();
        $this->getJson('/api/translation-review/models')->assertOk()->assertJsonCount(3,'models');
        $result=$this->postJson('/api/books/10/translation-review',$this->payload())->assertOk()->assertJsonCount(1,'reviews');
        $key=$result->json('reviews.0.review_key');$html=$result->json('target_content');
        $this->assertSame('r-0001', $key);
        $this->assertStringContainsString('Bir [[!'.$key.']]<em>yanlış</em>',$html);
        $this->assertSame($this->html,str_replace('[[!'.$key.']]','',$html));
        $this->assertSame($html,DB::table('chapters')->where('id',11)->value('target_content'));
        Http::assertSent(fn($r)=>str_ends_with($r->url(),'/chat/completions') && $r['reasoning']['effort']==='low' && str_contains($r['messages'][2]['content'],'Et galt ord.') && !str_contains($r['messages'][2]['content'],'Andre blokk.'));
        $this->postJson('/api/books/10/translation-review',$this->payload())->assertOk()->assertJsonCount(0,'reviews');
        $this->assertSame(1,DB::table('editorial_reviews')->count());
    }
    public function test_invalid_models_unowned_books_and_stale_snapshots_are_rejected(): void {
        $this->postJson('/api/books/10/translation-review',$this->payload())->assertUnauthorized();
        $this->owner();
        $this->postJson('/api/books/10/translation-review',array_replace($this->payload(),['model'=>'other/sol']))->assertUnprocessable();
        $this->postJson('/api/books/10/translation-review',array_replace($this->payload(),['target_html'=>'old']))->assertStatus(409);
        $this->postJson('/api/books/10/translation-review',array_replace($this->payload(),['chapter_id'=>99]))->assertNotFound();
        $this->postJson('/api/books/10/translation-review',array_replace($this->payload(),['block'=>99]))->assertUnprocessable();
        $u=new User;$u->id=8;$this->actingAs($u)->postJson('/api/books/10/translation-review',$this->payload())->assertNotFound();
        $this->assertSame(0,DB::table('editorial_reviews')->count());
    }
    public function test_invalid_model_quotes_do_not_create_notes_or_change_text(): void {
        $this->owner();$this->fake([['note'=>'Wrong','source_quote'=>'galt','target_quote'=>'invented quotation']]);
        $this->postJson('/api/books/10/translation-review',$this->payload())->assertStatus(502);
        $this->assertSame(0,DB::table('editorial_reviews')->count());
        $this->assertSame($this->html,DB::table('chapters')->where('id',11)->value('target_content'));
    }
    public function test_concurrent_edits_are_preserved(): void {
        $this->owner();app(\App\Services\TranslationReview::class)->models();
        Http::swap(new \Illuminate\Http\Client\Factory()); Http::preventStrayRequests(); Http::fake(['*/chat/completions'=>function(){DB::table('chapters')->where('id',11)->update(['target_content'=>'New human edit']);return Http::response(['choices'=>[['message'=>['content'=>'{"reviews":[]}']]]]);}]);
        $this->postJson('/api/books/10/translation-review',$this->payload())->assertStatus(409);
        $this->assertSame('New human edit',DB::table('chapters')->where('id',11)->value('target_content'));
    }
    public function test_review_numbers_follow_the_highest_book_marker_and_stored_review(): void {
        $this->owner();
        DB::table('chapters')->insert([
            ['id'=>12,'book_id'=>10,'source_content'=>'<p>[[!r-0041]]Original</p>','target_content'=>'<p>[[!r-0042]]Çeviri</p>'],
            ['id'=>13,'book_id'=>20,'source_content'=>'<p>[[!r-9999]]Other book</p>','target_content'=>'']
        ]);
        foreach (['r-0040','ai-43421e23-49a3-45c0-8558-32cc766c8bd4'] as $key) {
            DB::table('editorial_reviews')->insert(['book_id'=>10,'chapter_id'=>12,'review_key'=>$key,'note'=>'Existing note','status'=>'open']);
        }
        $finding=['note'=>'First new note','source_quote'=>'galt ord','target_quote'=>'yanlış sözcük'];
        $this->fake([$finding,array_replace($finding,['note'=>'Second new note'])]);
        $this->postJson('/api/books/10/translation-review',$this->payload())->assertOk()
            ->assertJsonPath('reviews.0.review_key','r-0043')->assertJsonPath('reviews.1.review_key','r-0044');
        $this->assertTrue(DB::table('editorial_reviews')->where('review_key','ai-43421e23-49a3-45c0-8558-32cc766c8bd4')->exists());
        // A review without a current text anchor still reserves its number; numbering grows past four digits.
        DB::table('editorial_reviews')->insert(['book_id'=>10,'chapter_id'=>12,'review_key'=>'r-9999','note'=>'Unanchored existing note','status'=>'open']);
        $this->fake([['note'=>'Third new note','source_quote'=>'Andre blokk.','target_quote'=>'İkinci blok.']]);
        $this->postJson('/api/books/10/translation-review',array_replace($this->payload(),['block'=>2]))->assertOk()->assertJsonPath('reviews.0.review_key','r-10000');
    }

    private function batchPayload(): array {
        return ['model'=>'openai/gpt-6-sol','prompt'=>'Find major meaning errors.',
            'blocks'=>[['chapter_id'=>11,'block'=>1],['chapter_id'=>11,'block'=>2]],
            'chapters'=>[['chapter_id'=>11,'target_html'=>DB::table('chapters')->where('id',11)->value('target_content')]]];
    }
    public function test_batch_uses_one_request_and_keeps_existing_reviews_while_adding_new_ones(): void {
        $this->owner();
        DB::table('editorial_reviews')->insert(['book_id'=>10,'chapter_id'=>11,'review_key'=>'r-0001','note'=>'Already flagged','source_quote'=>'galt ord','target_quote'=>'yanlış sözcük','status'=>'open']);
        $this->fake([
            ['block_index'=>0,'note'=>'Reworded duplicate','source_quote'=>'galt ord','target_quote'=>'yanlış sözcük'],
            ['block_index'=>1,'note'=>'New issue','source_quote'=>'Andre blokk.','target_quote'=>'İkinci blok.']
        ]);
        $response=$this->postJson('/api/books/10/translation-review/batch',$this->batchPayload())->assertOk()->assertJsonCount(1,'reviews')->assertJsonPath('reviews.0.review_key','r-0002');
        $this->assertStringContainsString('[[#2]][[!r-0002]]',$response->json('chapters.0.target_content'));
        $this->assertSame('Already flagged',DB::table('editorial_reviews')->where('review_key','r-0001')->value('note'));
        $this->assertSame(2,DB::table('editorial_reviews')->count());
        Http::assertSent(fn($r)=>str_ends_with($r->url(),'/chat/completions') && str_contains($r['messages'][2]['content'],'Already flagged') && str_contains($r['messages'][2]['content'],'Andre blokk.'));
        $this->assertCount(1,Http::recorded(fn($r)=>str_ends_with($r->url(),'/chat/completions')));
    }
    public function test_batch_rejects_wrong_block_quotes_and_stale_snapshots_atomically(): void {
        $this->owner();
        $this->fake([['block_index'=>1,'note'=>'Wrong block','source_quote'=>'galt ord','target_quote'=>'yanlış sözcük']]);
        $this->postJson('/api/books/10/translation-review/batch',$this->batchPayload())->assertStatus(502);
        $this->assertSame(0,DB::table('editorial_reviews')->count());
        $payload=$this->batchPayload();$payload['chapters'][0]['target_html']='stale';
        $this->postJson('/api/books/10/translation-review/batch',$payload)->assertStatus(409);
        $this->assertSame($this->html,DB::table('chapters')->where('id',11)->value('target_content'));
    }
    public function test_batch_checks_every_chapter_after_provider_returns(): void {
        $this->owner();app(\App\Services\TranslationReview::class)->models();
        DB::table('chapters')->insert(['id'=>12,'book_id'=>10,'source_content'=>'[[#3]]Three{{#3}}','target_content'=>'[[#3]]Uc{{#3}}']);
        $payload=$this->batchPayload();$payload['blocks'][]=['chapter_id'=>12,'block'=>3];$payload['chapters'][]=['chapter_id'=>12,'target_html'=>'[[#3]]Uc{{#3}}'];
        Http::swap(new \Illuminate\Http\Client\Factory());Http::preventStrayRequests();
        Http::fake(['*/chat/completions'=>function(){DB::table('chapters')->where('id',12)->update(['target_content'=>'Human change']);return Http::response(['choices'=>[['message'=>['content'=>'{"reviews":[]}']]]]);}]);
        $this->postJson('/api/books/10/translation-review/batch',$payload)->assertStatus(409);
        $this->assertSame('Human change',DB::table('chapters')->where('id',12)->value('target_content'));
        $this->assertSame(0,DB::table('editorial_reviews')->count());
    }
}
