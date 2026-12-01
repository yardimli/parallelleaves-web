<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::table('user_books', function (Blueprint $table) {
            $table->integer('sort_order')->nullable();
        });
    }
    public function down(): void {
        Schema::table('user_books', fn (Blueprint $table) => $table->dropColumn('sort_order'));
    }
};
