<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\UserBook;
use App\Services\TranslationReview;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use App\Support\EditorialMarkers;

class AiTranslationReviewController extends Controller {
    // Called while holding the book row lock, so concurrent reviews cannot reuse a number.
    private function highestReviewNumber(int $bookId): int {
        $highest = 0;
        $inspect = function (string $key) use (&$highest) {
            if (preg_match('/^r-([0-9]+)$/', $key, $match)) $highest = max($highest, (int)$match[1]);
        };
        foreach (DB::table('editorial_reviews')->where('book_id', $bookId)->pluck('review_key') as $key) $inspect($key);
        foreach (DB::table('chapters')->where('book_id', $bookId)->get(['source_content', 'target_content']) as $chapter) {
            foreach (['source_content', 'target_content'] as $field) {
                foreach (EditorialMarkers::keys($chapter->$field ?? '') as $key) $inspect($key);
            }
        }
        return $highest;
    }
    public function models(TranslationReview $service) { return response()->json(['models'=>$service->models()]); }
    public function run(Request $request, int $bookId, TranslationReview $service) {
        $book=UserBook::where('user_id',$request->user()->id)->findOrFail($bookId);
        abort_unless(Schema::hasTable('editorial_reviews'),409,'Run php artisan migrate first.');
        $data=$request->validate(['chapter_id'=>'required|integer','block'=>'required|integer|min:0','model'=>'required|string|max:200','prompt'=>'required|string|max:20000','target_html'=>'required|string|max:5000000']);
        $chapter=DB::table('chapters')->where('book_id',$bookId)->where('id',$data['chapter_id'])->first();
        abort_unless($chapter,404);
        abort_unless($chapter->target_content === $data['target_html'],409,'The translation changed. Refresh and retry the review.');
        abort_unless(in_array($data['model'],array_column($service->models(),'id'),true),422,'Choose an available OpenAI Terra, Sol or Astra model.');
        $pair=['source'=>$service->block($chapter->source_content ?? '',$data['block']),'target'=>$service->block($chapter->target_content ?? '',$data['block'])];
        abort_unless($pair['source'] !== '' && $pair['target'] !== '',422,'This block has no original or translation.');
        set_time_limit(210);
        $findings=$service->review($request->user()->openrouter_api_key ?? '',$data['model'],$data['prompt'],$pair,$book->codex_content ?? '');
        return DB::transaction(function () use ($chapter,$findings,$bookId,$service,$data) {
            DB::table('user_books')->where('id',$bookId)->lockForUpdate()->first();
            $current=DB::table('chapters')->where('id',$chapter->id)->lockForUpdate()->first();
            abort_unless($current && $current->source_content === $chapter->source_content && $current->target_content === $chapter->target_content,409,'The text changed during review. No findings were applied; retry with the latest text.');
            $html=$current->target_content; $created=[];
            $reviewNumber = $findings ? $this->highestReviewNumber($bookId) : 0;
            foreach ($findings as $finding) {
                if (DB::table('editorial_reviews')->where('book_id',$bookId)->where('chapter_id',$chapter->id)->where('note',$finding['note'])->where('target_quote',$finding['target_quote'])->exists()) continue;
                abort_if($reviewNumber >= PHP_INT_MAX, 409, 'The review number exceeds the supported range.');
                $key='r-'.str_pad((string)++$reviewNumber, 4, '0', STR_PAD_LEFT);
                $html=$service->anchor($html,$data['block'],$finding['target_quote'],$key);
                $row=['book_id'=>$bookId,'chapter_id'=>$chapter->id,'review_key'=>$key,'note'=>$finding['note'],'source_quote'=>$finding['source_quote'],'target_quote'=>$finding['target_quote'],'origin'=>'ai_review','status'=>'open','created_at'=>now(),'updated_at'=>now()];
                DB::table('editorial_reviews')->insert($row); $created[]=$row;
            }
            if ($created) DB::table('chapters')->where('id',$chapter->id)->update(['target_content'=>$html,'updated_at'=>now()]);
            return response()->json(['reviews'=>$created,'target_content'=>$html]);
        });
    }
}
