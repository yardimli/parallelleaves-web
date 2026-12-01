<?php

	namespace App\Models;

	use Illuminate\Database\Eloquent\Model;

	class UserBook extends Model
	{
		protected $table = 'user_books';

		protected $fillable = [
			'user_id',
			'title',
			'author',
			'status',
			'source_language',
			'target_language',
			'rephrase_settings',
			'translate_settings',
			'codex_content',
			'codex_status',
			'codex_chunks_total',
			'codex_chunks_processed',
			'style_analysis_content',
			'style_analysis_status',
			'style_analysis_percent',
			'style_analysis_chunks_total',
			'style_analysis_chunks_processed',
		];

        public function scopeDashboardOrder($query) {
            if (\Illuminate\Support\Facades\Schema::hasColumn('user_books', 'sort_order')) {
                $query->orderByRaw('user_books.sort_order IS NULL ASC')->orderBy('user_books.sort_order');
            }
            return $query->orderBy('user_books.updated_at', 'desc')->orderBy('user_books.id', 'desc');
        }

		public function user()
		{
			return $this->belongsTo(User::class);
		}

		public function chapters()
		{
			return $this->hasMany(Chapter::class, 'book_id')->orderBy('chapter_order');
		}

		public function images()
		{
			return $this->hasMany(Image::class, 'book_id');
		}
	}
