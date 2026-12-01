<?php
namespace App\Http\Controllers\Api;
use App\Http\Controllers\Controller;
use App\Models\UserBook;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
class EditorialReviewsController extends Controller {
    private function owned(Request $request, int $bookId): void {
        UserBook::where('user_id', $request->user()->id)->findOrFail($bookId);
        abort_unless(Schema::hasTable('editorial_reviews'), 409, 'Editorial reviews need the database migration. Run php artisan migrate before importing a review project.');
    }
    public function index(Request $request, int $bookId) {
        $this->owned($request, $bookId);
        return response()->json(['reviews'=>DB::table('editorial_reviews')->where('book_id', $bookId)->orderBy('id')->get()]);
    }
    public function destroy(Request $request, int $bookId, string $key) {
        $this->owned($request, $bookId);
        $request->validate(['confirmed'=>'required|accepted']);
        DB::transaction(function () use ($bookId, $key) {
            // Serialize against chapter saves so an in-flight autosave cannot restore anchors.
            DB::table('user_books')->where('id', $bookId)->lockForUpdate()->first();
            $review = DB::table('editorial_reviews')->where('book_id', $bookId)->where('review_key', $key)->lockForUpdate()->first();
            abort_unless($review, 404);
            $marker = '[[!' . $review->review_key . ']]';
            // Also remove copied/moved occurrences elsewhere in this book.
            foreach (DB::table('chapters')->where('book_id', $bookId)->lockForUpdate()->get() as $chapter) {
                $changes = [];
                foreach (['source_content','target_content'] as $field) {
                    if (str_contains($chapter->$field ?? '', $marker)) $changes[$field] = str_replace($marker, '', $chapter->$field);
                }
                if ($changes) DB::table('chapters')->where('id', $chapter->id)->update($changes + ['updated_at'=>now()]);
            }
            DB::table('editorial_reviews')->where('id', $review->id)->delete();
        });
        return response()->json(['deleted'=>true, 'review_key'=>$key]);
    }
    public function update(Request $request, int $bookId, string $key) {
        $this->owned($request, $bookId);
        $data=$request->validate(['status'=>'required|in:open,resolved','resolution_note'=>'nullable|string|max:10000']);
        $query=DB::table('editorial_reviews')->where('book_id', $bookId)->where('review_key', $key);
        abort_unless((clone $query)->exists(),404);
        $query->update($data+['updated_at'=>now()]);
        return response()->json(['review'=>$query->first()]);
    }
}
