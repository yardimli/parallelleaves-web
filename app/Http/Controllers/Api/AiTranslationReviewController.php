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
    private function existingReviews(int $bookId, int $chapterId, string $target): array {
        return DB::table('editorial_reviews')->where('book_id',$bookId)->where('chapter_id',$chapterId)
            ->get(['note','source_quote','target_quote'])->filter(fn($r)=>is_string($r->target_quote) && $r->target_quote!=='' && str_contains($target,$r->target_quote))->map(fn($r)=>(array)$r)->values()->all();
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
        $pair['existing_reviews']=$this->existingReviews($bookId,$chapter->id,$pair['target']);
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

    public function batch(Request $request, int $bookId, TranslationReview $service) {
        $book=UserBook::where('user_id',$request->user()->id)->findOrFail($bookId);
        abort_unless(Schema::hasTable('editorial_reviews'),409,'Run php artisan migrate first.');
        $data=$request->validate([
            'model'=>'required|string|max:200','prompt'=>'required|string|max:20000',
            'blocks'=>'required|array|min:1|max:100',
            'blocks.*.chapter_id'=>'required|integer','blocks.*.block'=>'required|integer|min:0',
            'chapters'=>'required|array|min:1|max:100',
            'chapters.*.chapter_id'=>'required|integer|distinct','chapters.*.target_html'=>'required|string|max:5000000',
        ]);
        abort_unless(in_array($data['model'],array_column($service->models(),'id'),true),422,'Choose an available review model.');
        $snapshots=[];
        foreach ($data['chapters'] as $input) {
            $chapter=DB::table('chapters')->where('book_id',$bookId)->where('id',$input['chapter_id'])->first();
            abort_unless($chapter,404);
            abort_unless($chapter->target_content===$input['target_html'],409,'The translation changed. Refresh and retry.');
            $snapshots[$chapter->id]=$chapter;
        }
        $pairs=[];$seen=[];$words=0;
        foreach ($data['blocks'] as $index=>$input) {
            $chapter=$snapshots[$input['chapter_id']] ?? null;
            abort_unless($chapter,422,'Missing chapter snapshot.');
            $identity=$chapter->id.':'.$input['block'];
            abort_if(isset($seen[$identity]),422,'Duplicate block.');$seen[$identity]=true;
            $source=$service->block($chapter->source_content ?? '',$input['block']);
            $target=$service->block($chapter->target_content ?? '',$input['block']);
            abort_unless($source!=='' && $target!=='',422,'A block has no original or translation.');
            $words+=count(preg_split('/\s+/u',$source,-1,PREG_SPLIT_NO_EMPTY));
            $pairs[]=['block_index'=>$index,'source'=>$source,'target'=>$target,'existing_reviews'=>$this->existingReviews($bookId,$chapter->id,$target)];
        }
        // Never split an oversized existing block; otherwise keep the request near 5,000 words.
        abort_if(count($pairs)>1 && $words>5500,422,'Review batch is too large.');
        set_time_limit(210);
        $findings=$service->review($request->user()->openrouter_api_key ?? '',$data['model'],$data['prompt'],['blocks'=>$pairs],$book->codex_content ?? '');
        return DB::transaction(function () use ($bookId,$snapshots,$findings,$data,$service) {
            DB::table('user_books')->where('id',$bookId)->lockForUpdate()->first();
            $html=[];$created=[];
            foreach ($snapshots as $id=>$snapshot) {
                $current=DB::table('chapters')->where('id',$id)->lockForUpdate()->first();
                abort_unless($current && $current->source_content===$snapshot->source_content && $current->target_content===$snapshot->target_content,409,'The text changed during review. No findings were applied.');
                $html[$id]=$current->target_content;
            }
            $number=$findings ? $this->highestReviewNumber($bookId) : 0;
            foreach ($findings as $finding) {
                $input=$data['blocks'][$finding['block_index']];$id=$input['chapter_id'];
                if (DB::table('editorial_reviews')->where('book_id',$bookId)->where('chapter_id',$id)->where('note',$finding['note'])->where('target_quote',$finding['target_quote'])->exists()) continue;
                abort_if($number>=PHP_INT_MAX,409,'Review number exceeds the supported range.');
                $key='r-'.str_pad((string)++$number,4,'0',STR_PAD_LEFT);
                $html[$id]=$service->anchor($html[$id],$input['block'],$finding['target_quote'],$key);
                $row=['book_id'=>$bookId,'chapter_id'=>$id,'review_key'=>$key,'note'=>$finding['note'],'source_quote'=>$finding['source_quote'],'target_quote'=>$finding['target_quote'],'origin'=>'ai_review','status'=>'open','created_at'=>now(),'updated_at'=>now()];
                DB::table('editorial_reviews')->insert($row);$created[]=$row;
            }
            $chapters=[];
            foreach ($html as $id=>$content) {
                if ($content!==$snapshots[$id]->target_content) DB::table('chapters')->where('id',$id)->update(['target_content'=>$content,'updated_at'=>now()]);
                $chapters[]=['chapter_id'=>$id,'target_content'=>$content];
            }
            return response()->json(['reviews'=>$created,'chapters'=>$chapters]);
        });
    }
}
