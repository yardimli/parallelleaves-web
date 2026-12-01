<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::create('editorial_reviews', function (Blueprint $table) {
            $table->id();
            $table->unsignedInteger('book_id');
            $table->unsignedInteger('chapter_id');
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
