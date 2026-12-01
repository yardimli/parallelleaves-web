<?php

namespace Tests\Feature;

use Tests\TestCase;
use Illuminate\Database\MySqlConnection;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Database\Schema\Grammars\MySqlGrammar;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class EditorialReviewMigrationTest extends TestCase
{
    private function migration() {
        return require database_path('migrations/2026_12_01_000001_create_editorial_reviews_table.php');
    }

    public function test_mysql_foreign_key_columns_match_signed_parent_ids(): void {
        $sql = [];
        Schema::shouldReceive('hasTable')->once()->with('editorial_reviews')->andReturn(false);
        Schema::shouldReceive('create')->once()->with('editorial_reviews', \Mockery::on(function ($callback) use (&$sql) {
            $blueprint = new Blueprint('editorial_reviews');
            $blueprint->create();
            $callback($blueprint);
            $connection = new MySqlConnection(null, 'test', '', ['driver'=>'mysql']);
            $sql = $blueprint->toSql($connection, new MySqlGrammar);
            return true;
        }));
        $this->migration()->up();
        $ddl = implode("\n", $sql);
        $this->assertStringContainsString('`book_id` int not null', $ddl);
        $this->assertStringContainsString('`chapter_id` int not null', $ddl);
        $this->assertStringNotContainsString('`book_id` int unsigned', $ddl);
        $this->assertStringNotContainsString('`chapter_id` int unsigned', $ddl);
        $this->assertStringContainsString('references `user_books` (`id`) on delete cascade', $ddl);
        $this->assertStringContainsString('references `chapters` (`id`) on delete cascade', $ddl);
        $this->assertStringContainsString('engine = InnoDB', $ddl);
    }

    private function preparePartialTable(): void {
        config(['database.default'=>'sqlite','database.connections.sqlite.database'=>':memory:']);
        DB::purge('sqlite');
        DB::statement('CREATE TABLE user_books (id INTEGER PRIMARY KEY)');
        DB::statement('CREATE TABLE chapters (id INTEGER PRIMARY KEY)');
        // Emulate a table left by interrupted MySQL DDL, without foreign keys.
        DB::statement('CREATE TABLE editorial_reviews (id INTEGER PRIMARY KEY, note TEXT)');
        DB::table('user_books')->insert(['id'=>10]);
        DB::table('chapters')->insert(['id'=>11]);
    }

    public function test_retry_recreates_empty_partial_table_and_preserves_parents(): void {
        $this->preparePartialTable();
        $this->migration()->up();
        $this->assertTrue(Schema::hasColumns('editorial_reviews', ['book_id','chapter_id','review_key','resolution_note']));
        $this->assertSame(2, count(DB::select("PRAGMA foreign_key_list('editorial_reviews')")));
        $this->assertSame(1, DB::table('user_books')->count());
        $this->assertSame(1, DB::table('chapters')->count());
    }

    public function test_retry_refuses_to_discard_existing_review_data(): void {
        $this->preparePartialTable();
        DB::table('editorial_reviews')->insert(['id'=>1,'note'=>'Keep this review']);
        try {
            $this->migration()->up();
            $this->fail('Expected a nonempty-table safeguard');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('refusing to recreate', $e->getMessage());
        }
        $this->assertSame('Keep this review', DB::table('editorial_reviews')->value('note'));
        $this->assertSame(1, DB::table('user_books')->count());
        $this->assertSame(1, DB::table('chapters')->count());
    }
}
