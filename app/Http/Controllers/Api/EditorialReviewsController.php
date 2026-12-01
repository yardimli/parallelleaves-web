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
    public function update(Request $request, int $bookId, string $key) {
        $this->owned($request, $bookId);
        $data=$request->validate(['status'=>'required|in:open,resolved','resolution_note'=>'nullable|string|max:10000']);
        $query=DB::table('editorial_reviews')->where('book_id', $bookId)->where('review_key', $key);
        abort_unless((clone $query)->exists(),404);
        $query->update($data+['updated_at'=>now()]);
        return response()->json(['review'=>$query->first()]);
    }
}
