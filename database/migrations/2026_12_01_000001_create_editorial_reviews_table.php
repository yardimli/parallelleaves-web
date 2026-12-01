<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
return new class extends Migration {
    public function up(): void {
        // MySQL DDL is not transactional: a failed foreign key can leave the
        // table behind without recording this migration as completed.
        if (Schema::hasTable('editorial_reviews')) {
            if (DB::table('editorial_reviews')->exists()) {
                throw new \RuntimeException('editorial_reviews already contains data; refusing to recreate it. Repair its foreign keys before retrying this migration.');
            }
            Schema::drop('editorial_reviews');
        }
        Schema::create('editorial_reviews', function (Blueprint $table) {
            $table->engine = 'InnoDB';
            $table->id();
            // The existing user_books.id and chapters.id are signed INTs.
            $table->integer('book_id');
            $table->integer('chapter_id');
            $table->string('review_key', 64);
            $table->text('note');
            $table->text('source_quote')->nullable();
            $table->text('target_quote')->nullable();
            $table->string('origin', 30)->default('human_reference');
            $table->string('status', 20)->default('open');
            $table->text('resolution_note')->nullable();
            $table->timestamps();
            $table->unique(['book_id', 'review_key']);
            $table->index(['book_id', 'status']);
            $table->foreign('book_id')->references('id')->on('user_books')->cascadeOnDelete();
            $table->foreign('chapter_id')->references('id')->on('chapters')->cascadeOnDelete();
        });
    }
    public function down(): void { Schema::dropIfExists('editorial_reviews'); }
};
