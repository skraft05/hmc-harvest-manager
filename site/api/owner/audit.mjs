import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/owner/audit')

export default route
export { route as GET }
